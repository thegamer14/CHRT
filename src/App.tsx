import { useEffect, useMemo, useRef, useState } from "react";
import { AudioEngine } from "./audio/engine";
import { buildChartSynthEvents } from "./audio/synth";
import { estimateChartOffset, noteOnsetTimes, offsetMatchIsClear } from "./audio/align";
import { formatBpm, snapTick, snapTicks, Timing } from "./core/timing";
import type { Chart, ChartEvent, Difficulty, InstrumentId, Note, Phrase, SongMeta } from "./core/types";
import {
  DIFFICULTIES,
  INSTRUMENTS,
  INSTRUMENT_ORDER,
  VOCAL_MAX_PITCH,
  VOCAL_MIN_PITCH,
  createEmptyChart,
  difficultiesFor,
  emptyTrack,
  ensureTrack,
  findTrack,
  isHarmonyInstrument,
  isVocalPartInstrument,
  sortNotes,
  supportsReduction,
  uid,
} from "./core/types";
import { simplifyNotesFor } from "./core/simplify";
import { parseMidi } from "./core/midi";
import { buildChartFromMidi, scanMidiForChart, type MidiChartScan } from "./core/midiChart";
import { parseTtml, ttmlToLyricLines } from "./core/ttml";
import {
  detectBeatTempoMap,
  detectTempoMap,
  monoFromBuffer,
  wouldCollapseTempoMap,
} from "./core/tempoDetect";
import {
  starPowerCapacity,
  suggestStarPower,
  withStarPowerSuggestions,
} from "./core/starPower";
import { readScoreFile, isScoreFile } from "./core/scoreImport";
import {
  autoChartTrackSet,
  buildVocalTrackEvents,
  type AutoChartTrackRequest,
} from "./core/autochart";
import {
  fetchCoverGroup,
  fetchImage,
  findLyrics,
  lookupReleaseDetails,
  lrcToLyricLines,
  searchSong,
} from "./core/lookup";
import {
  addLyricLine,
  deleteLyricLine,
  isLyricEvent,
  lyricLines,
  phraseMarker,
  setLyricLineText,
  sortChartEventList,
  sortChartEvents,
  writeLyricLines,
  type LyricLine,
} from "./core/lyrics";
import { parseProject, loadAutosave, saveAutosave, sanitizeChart, withAllTracks } from "./io/project";
import {
  applyIni,
  collectZipFiles,
  isAudioFile,
  isMidiFile,
  isTtmlFile,
  pickAudioFile,
  readSongPackageFiles,
  sanitizeFolderName,
  type ImportedSong,
  type NamedFile,
} from "./io/package";
import { isStfsPackage, readSongDta, readStfsPackage } from "./io/stfs";
import { TopBar } from "./components/TopBar";
import { Toolbar } from "./components/Toolbar";
import { Sidebar } from "./components/Sidebar";
import { Inspector } from "./components/Inspector";
import { Timeline, type TimelineActions, type ViewWindow } from "./components/Timeline";
import { SongMap, songDuration } from "./components/SongMap";
import { buildRows } from "./components/timelineLayout";
import { Button } from "./components/ui";
import { ImportDialog } from "./components/dialogs/ImportDialog";
import { AutoChartDialog, type AutoChartPayload } from "./components/dialogs/AutoChartDialog";
import { ExportDialog } from "./components/dialogs/ExportDialog";
import {
  MidiImportDialog,
  type MidiAutoChartOptions,
  type MidiImportOptions,
} from "./components/dialogs/MidiImportDialog";
import { HelpDialog } from "./components/dialogs/HelpDialog";
import { useChartHistory } from "./state/useChartHistory";

type DialogKind = "import" | "auto" | "export" | "help" | "midi" | null;

const AUTOSAVE_DELAY = 900;

function samePhraseLayout(a: Phrase[], b: Phrase[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (phrase, index) =>
        phrase.tick === b[index].tick &&
        phrase.length === b[index].length &&
        phrase.kind === b[index].kind,
    )
  );
}

export default function App() {
  const restored = useMemo(() => loadAutosave(), []);
  const initialChart = useMemo(
    () => withAllTracks(restored?.chart ? sanitizeChart(restored.chart) : createEmptyChart()),
    [restored],
  );
  const history = useChartHistory(initialChart);
  const { chart, revision } = history;

  const engineRef = useRef<AudioEngine | null>(null);
  if (!engineRef.current) engineRef.current = new AudioEngine();
  const engine = engineRef.current;

  const [instrument, setInstrument] = useState<InstrumentId>("guitar");
  const [difficulty, setDifficulty] = useState<Difficulty>("Expert");
  const [selection, setSelection] = useState<string[]>([]);
  const [playheadTick, setPlayheadTick] = useState(0);
  const [snap, setSnap] = useState(16);
  const [view, setView] = useState<ViewWindow>({ startTime: 0, pxPerSecond: 200 });
  const [viewportWidth, setViewportWidth] = useState(900);
  const [follow, setFollow] = useState(true);
  const [projectName, setProjectName] = useState(chart.meta.name || "Untitled");
  const [folderName, setFolderName] = useState(chart.meta.name || "New Song");
  const [audio, setAudio] = useState<{ blob: Blob; name: string } | null>(null);
  const [audioVersion, setAudioVersion] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [volume, setVolume] = useState(0.85);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [toast, setToast] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [welcomeDismissed, setWelcomeDismissed] = useState(false);
  const [midiScan, setMidiScan] = useState<{
    scan: MidiChartScan;
    fileName: string;
    audio: { blob: Blob; name: string } | null;
    iniText: string | null;
    note: string | null;
  } | null>(null);
  const [midiBusy, setMidiBusy] = useState(false);
  const [cover, setCover] = useState<{ blob: Blob; url: string; name: string } | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [alignBusy, setAlignBusy] = useState(false);

  const timing = useMemo(() => Timing.fromChart(chart), [chart, revision]);
  const activeDifficulty: Difficulty = INSTRUMENTS[instrument].hasNotes ? difficulty : "Expert";
  const track = useMemo(
    () => findTrack(chart, instrument, activeDifficulty) ?? emptyTrack(instrument, activeDifficulty),
    [chart, instrument, activeDifficulty, revision],
  );
  const selectionSet = useMemo(() => new Set(selection), [selection]);
  const selectedNotes = useMemo(
    () => track.notes.filter((note) => selectionSet.has(note.id)),
    [track, selectionSet, revision],
  );

  const totalNotes = chart.tracks.reduce((sum, entry) => sum + entry.notes.length, 0);
  const hasContent = totalNotes > 0 || Boolean(audio);
  const songLength = songDuration(chart, timing, engine);
  const lastTick = timing.tickAtSeconds(songLength);

  const timingRef = useRef(timing);
  timingRef.current = timing;
  const chartRef = useRef(chart);
  chartRef.current = chart;

  const loadAudio = async (blob: Blob, name: string) => {
    await engine.load(blob, name);
    engine.setVolume(volume);
    engine.setRate(rate);
    setAudio({ blob, name });
    setAudioVersion((value) => value + 1);
    setPlaying(false);
  };

  useEffect(() => {
    engine.setVolume(volume);
  }, [engine, volume]);

  useEffect(() => {
    engine.setRate(rate);
  }, [engine, rate]);

  useEffect(() => {
    const wasPlaying = { current: false };
    const interval = window.setInterval(() => {
      const isPlaying = engine.playing;
      if (wasPlaying.current && !isPlaying) {
        setPlayheadTick(
          Math.max(0, timingRef.current.tickAtSeconds(engine.position - chartRef.current.meta.offset)),
        );
      }
      wasPlaying.current = isPlaying;
      setPlaying(isPlaying);
    }, 150);
    return () => window.clearInterval(interval);
  }, [engine]);

  useEffect(() => {
    if (!restored) return;
    setToast({
      kind: "info",
      text: restored.audioName
        ? `Restored "${restored.chart.meta.name || "your last session"}". Re-import ${restored.audioName} to hear it.`
        : "Restored your last session from this browser.",
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 6000);
    return () => window.clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      saveAutosave(chart, audio?.name);
    }, AUTOSAVE_DELAY);
    return () => window.clearTimeout(id);
  }, [chart, revision, audio]);

  const tickFromAudio = (seconds: number) => Math.max(0, timing.tickAtSeconds(seconds - chart.meta.offset));

  const seek = (tick: number, reveal = true) => {
    const next = Math.max(0, tick);
    setPlayheadTick(next);
    engine.seek(Math.max(0, timing.secondsAtTick(next) + chart.meta.offset));
    if (reveal) {
      const seconds = timing.secondsAtTick(next);
      const windowSeconds = viewportWidth / view.pxPerSecond;
      if (seconds < view.startTime + windowSeconds * 0.04 || seconds > view.startTime + windowSeconds * 0.96) {
        setView({
          startTime: Math.max(0, seconds - windowSeconds * 0.25),
          pxPerSecond: view.pxPerSecond,
        });
      }
    }
  };

  const togglePlay = () => {
    const guideAvailable = chart.tracks.some((entry) => entry.notes.length > 0);
    if (!engine.buffer && !guideAvailable) {
      setToast({
        kind: "error",
        text: "Nothing to play yet — import an audio file or chart a few notes (the grid plays them as a guide track).",
      });
      return;
    }
    void engine.resume();
    if (engine.playing) {
      engine.pause();
      setPlayheadTick(tickFromAudio(engine.position));
    } else {
      const position = engine.position >= engine.duration - 0.05 ? 0 : engine.position;
      if (engine.buffer) {
        engine.play(position);
      } else {
        engine.playGuide(buildChartSynthEvents(chart, timing), songLength, position);
      }
    }
    setPlaying(engine.playing);
  };

  const stop = () => {
    engine.stop();
    setPlaying(false);
    setPlayheadTick(0);
    setView({ startTime: 0, pxPerSecond: view.pxPerSecond });
  };

  const actions: TimelineActions = {
    seek,
    beginEdit: history.pushUndo,
    addNote: (tick, type) => {
      const id = uid();
      track.notes.push({ id, tick, type, length: 0 });
      sortNotes(track.notes);
      history.touch();
      return id;
    },
    deleteNotes: (ids) => {
      const set = new Set(ids);
      track.notes = track.notes.filter((note) => !set.has(note.id));
      setSelection((current) => current.filter((id) => !set.has(id)));
      history.touch();
    },
    moveNote: (id, tick, type) => {
      const note = track.notes.find((candidate) => candidate.id === id);
      if (!note) return;
      note.tick = Math.max(0, Math.round(tick));
      note.type = type;
      sortNotes(track.notes);
      history.touch();
    },
    resizeNote: (id, length) => {
      const note = track.notes.find((candidate) => candidate.id === id);
      if (!note) return;
      note.length = Math.max(0, Math.round(length));
      history.touch();
    },
    select: setSelection,
    addPhrase: (tick, length) => {
      const id = uid("p");
      track.phrases.push({ id, tick, length, kind: "starpower" });
      track.phrases.sort((a, b) => a.tick - b.tick);
      history.touch();
      return id;
    },
    resizePhrase: (id, length) => {
      const phrase = track.phrases.find((candidate) => candidate.id === id);
      if (!phrase) return;
      const next = Math.max(0, Math.round(length));
      if (phrase.auto && phrase.length !== next) delete phrase.auto;
      phrase.length = next;
      history.touch();
    },
    deletePhrase: (id) => {
      const phrase = track.phrases.find((candidate) => candidate.id === id);
      if (!phrase) return;
      if (phrase.kind === "starpower") {
        track.starPowerSkips = [
          ...(track.starPowerSkips ?? []),
          { tick: phrase.tick, length: phrase.length },
        ];
      }
      track.phrases = track.phrases.filter((candidate) => candidate.id !== id);
      history.touch();
    },
    normalize: () => {
      normalizeTrackNotes(track);
      history.touch();
    },
  };

  const deleteSelection = () => {
    if (!selection.length) return;
    history.commit((c) => {
      const target = ensureTrack(c, instrument, activeDifficulty);
      const set = new Set(selection);
      target.notes = target.notes.filter((note) => !set.has(note.id));
    });
    setSelection([]);
  };

  const nudgeSelection = (deltaTick: number, deltaRow: number) => {
    if (!selection.length) return;
    history.commit((c) => {
      const target = ensureTrack(c, instrument, activeDifficulty);
      const rows = buildRows(INSTRUMENTS[instrument]);
      const set = new Set(selection);
      for (const note of target.notes) {
        if (!set.has(note.id)) continue;
        if (deltaTick) note.tick = Math.max(0, note.tick + deltaTick);
        if (deltaRow) {
          if (!rows.length) {
            note.type = Math.min(
              VOCAL_MAX_PITCH - VOCAL_MIN_PITCH,
              Math.max(0, note.type - deltaRow),
            );
          } else {
            const index = rows.findIndex((row) => row.type === note.type);
            if (index < 0) continue;
            const next = Math.min(rows.length - 1, Math.max(0, index + deltaRow));
            note.type = rows[next].type;
          }
        }
      }
      sortNotes(target.notes);
    });
  };

  const placeNote = (laneIndex: number) => {
    if (!INSTRUMENTS[instrument].hasNotes) return;
    const lane = INSTRUMENTS[instrument].lanes[laneIndex];
    if (!lane) return;
    const tick = snapTick(playheadTick, chart.resolution, snap);
    history.commit((c) => {
      const target = ensureTrack(c, instrument, difficulty);
      if (target.notes.some((note) => note.tick === tick && note.type === lane.type)) return;
      target.notes.push({ id: uid(), tick, type: lane.type, length: 0 });
      sortNotes(target.notes);
    });
  };

  const toggleOpenNote = () => {
    const openType = INSTRUMENTS[instrument].openType;
    if (openType == null) return;
    const tick = snapTick(playheadTick, chart.resolution, snap);
    history.commit((c) => {
      const target = ensureTrack(c, instrument, difficulty);
      const existing = target.notes.find((note) => note.tick === tick && note.type === openType);
      if (existing) {
        target.notes = target.notes.filter((note) => note.id !== existing.id);
      } else {
        target.notes.push({ id: uid(), tick, type: openType, length: 0 });
        sortNotes(target.notes);
      }
    });
  };

  const cycleForce = () => {
    if (!selection.length) return;
    const current = selectedNotes[0]?.force;
    const next: Note["force"] = current === "hopo" ? "tap" : current === "tap" ? undefined : "hopo";
    history.commit((c) => {
      const target = ensureTrack(c, instrument, difficulty);
      const set = new Set(selection);
      for (const note of target.notes) {
        if (!set.has(note.id)) continue;
        if (next) note.force = next;
        else delete note.force;
      }
    });
  };

  const setNoteForce = (force: "hopo" | "tap" | null) => {
    if (!selection.length) return;
    history.commit((c) => {
      const target = ensureTrack(c, instrument, difficulty);
      const set = new Set(selection);
      for (const note of target.notes) {
        if (!set.has(note.id)) continue;
        if (force) note.force = force;
        else delete note.force;
      }
    });
  };

  const toggleCymbal = () => {
    const cymbalLanes = selectedNotes.filter((note) => note.type >= 2 && note.type <= 4);
    if (!cymbalLanes.length) return;
    const makeCymbal = !cymbalLanes.every((note) => note.cymbal);
    history.commit((c) => {
      const target = ensureTrack(c, instrument, difficulty);
      const set = new Set(selection);
      for (const note of target.notes) {
        if (!set.has(note.id)) continue;
        if (note.type < 2 || note.type > 4) continue;
        if (makeCymbal) note.cymbal = true;
        else delete note.cymbal;
      }
    });
  };

  const makeOpen = () => {
    const openType = INSTRUMENTS[instrument].openType;
    if (!INSTRUMENTS[instrument].hasNotes) return;
    if (openType == null || selectedNotes.length !== 1) return;
    const id = selectedNotes[0].id;
    const alreadyOpen = selectedNotes[0].type === openType;
    history.commit((c) => {
      const target = ensureTrack(c, instrument, difficulty);
      const note = target.notes.find((candidate) => candidate.id === id);
      if (note) note.type = alreadyOpen ? 0 : openType;
      sortNotes(target.notes);
    });
  };

  const addStarPower = () => {
    if (!INSTRUMENTS[instrument].hasNotes) return;
    const tick = snapTick(playheadTick, chart.resolution, snap);
    const length = timing.ticksPerMeasure(tick);
    history.commit((c) => {
      const target = ensureTrack(c, instrument, difficulty);
      target.phrases.push({ id: uid("p"), tick, length, kind: "starpower" });
      target.phrases.sort((a, b) => a.tick - b.tick);
    });
  };

  const clearStarPowerSkips = () => {
    const count = track.starPowerSkips?.length ?? 0;
    if (!count) return;
    history.commit((c) => {
      const target = ensureTrack(c, instrument, difficulty);
      delete target.starPowerSkips;
    });
    setToast({
      kind: "info",
      text: `Cleared ${count} deleted star power spot${count === 1 ? "" : "s"}; Suggest star power can use ${count === 1 ? "it" : "them"} again.`,
    });
  };

  const suggestStarPowerPhrases = () => {
    const capacity = starPowerCapacity(track.notes, timing, track.phrases);
    if (!capacity) {
      setToast({
        kind: "info",
        text: "Not enough charted notes to suggest star power yet — chart a verse or two first.",
      });
      return;
    }
    if (capacity.remaining === 0) {
      setToast({
        kind: "info",
        text: `This difficulty already has ${capacity.used} hand-placed star power phrase${capacity.used === 1 ? "" : "s"}, which fills the auto-suggestion limit of ${capacity.limit}. Adjust or remove some first.`,
      });
      return;
    }
    const suggestions = suggestStarPower(track.notes, timing, track.phrases, {
      avoid: track.starPowerSkips,
    });
    if (!suggestions.length) {
      setToast({
        kind: "info",
        text: "No stretch of bars stands out enough for a new phrase — the existing phrases already cover the busiest parts.",
      });
      return;
    }
    const nextPhrases = withStarPowerSuggestions(track.phrases, suggestions, () => uid("p"));
    if (samePhraseLayout(track.phrases, nextPhrases)) {
      setToast({
        kind: "info",
        text: "Star power suggestions are already up to date — nothing to change.",
      });
      return;
    }
    history.commit((c) => {
      ensureTrack(c, instrument, difficulty).phrases = nextPhrases;
    });
    setToast({
      kind: "info",
      text: `Updated ${suggestions.length} auto star power phrase${suggestions.length === 1 ? "" : "s"} on the densest bars. Hand-placed phrases were left alone.`,
    });
  };

  const toggleDoubleKick = () => {
    const kicks = selectedNotes.filter((note) => note.type === 0);
    if (!kicks.length) return;
    const makeDouble = !kicks.every((note) => note.doubleKick);
    history.commit((c) => {
      const target = ensureTrack(c, instrument, difficulty);
      const set = new Set(selection);
      for (const note of target.notes) {
        if (!set.has(note.id) || note.type !== 0) continue;
        if (makeDouble) note.doubleKick = true;
        else delete note.doubleKick;
      }
    });
  };

  const setNoteDynamic = (dynamic: "accent" | "ghost" | null) => {
    if (!selection.length) return;
    history.commit((c) => {
      const target = ensureTrack(c, instrument, difficulty);
      const set = new Set(selection);
      for (const note of target.notes) {
        if (!set.has(note.id) || note.type === 0) continue;
        if (dynamic) note.dynamic = dynamic;
        else delete note.dynamic;
      }
    });
  };

  const clearTrack = () => {
    history.commit((c) => {
      const target = ensureTrack(c, instrument, difficulty);
      target.notes = [];
      target.phrases = [];
      target.events = [];
      delete target.starPowerSkips;
    });
    setSelection([]);
    setToast({ kind: "info", text: `Cleared ${INSTRUMENTS[instrument].name} · ${difficulty}.` });
  };

  const reduceFromExpert = () => {
    if (!supportsReduction(instrument)) return;
    const expert = findTrack(chart, instrument, "Expert");
    if (!expert || !expert.notes.length) return;
    const context = {
      resolution: chart.resolution,
      bpmAtTick: (tick: number) => timing.bpmAtTick(tick),
    };
    const simplified = simplifyNotesFor(instrument, expert.notes, difficulty, context);
    history.commit((c) => {
      const target = ensureTrack(c, instrument, difficulty);
      target.notes = simplified.map((note) => ({ ...note, id: uid() }));
      delete target.starPowerSkips;
    });
    setSelection([]);
    setToast({
      kind: "info",
      text: `Reduced ${simplified.length} notes from Expert into ${difficulty}. Playtest and fix the rough spots.`,
    });
  };

  const updateMeta = (patch: Partial<SongMeta>) => {
    Object.assign(chart.meta, patch);
    if (patch.name != null) {
      setProjectName(patch.name);
      if (!folderName || folderName === "New Song") setFolderName(patch.name || "New Song");
    }
    history.touch();
  };

  const lookupSongInfo = async () => {
    const { name, artist } = chart.meta;
    if (!name.trim() || !artist.trim()) {
      setToast({ kind: "error", text: "Enter the song title and artist first." });
      return;
    }
    setLookupBusy(true);
    try {
      const matches = await searchSong(name, artist);
      if (!matches.length) {
        setToast({ kind: "error", text: "No match found on MusicBrainz for that title and artist." });
        return;
      }
      const best = matches[0];
      const details = best.releaseGroupId
        ? await lookupReleaseDetails(best.recordingId)
        : null;
      updateMeta({
        album: details?.album || best.album || chart.meta.album,
        year: details?.year || best.year || chart.meta.year,
      });
      let foundCover = false;
      let coverBlob = best.coverUrl ? await fetchImage(best.coverUrl) : null;
      if (!coverBlob && details?.releaseGroupId) {
        coverBlob = await fetchCoverGroup(details.releaseGroupId);
      }
      if (coverBlob) {
        setCover((previous) => {
          if (previous) URL.revokeObjectURL(previous.url);
          return { blob: coverBlob!, url: URL.createObjectURL(coverBlob!), name: "album.png" };
        });
        foundCover = true;
      }
      setToast({
        kind: "info",
        text: `Matched "${best.title}" by ${best.artist}${details?.album || best.album ? ` — ${details?.album || best.album}` : ""}${details?.year || best.year ? ` (${details?.year || best.year})` : ""}${foundCover ? ", album art added" : ""}.`,
      });
    } catch (cause) {
      setToast({
        kind: "error",
        text: cause instanceof Error ? cause.message : "The metadata lookup failed.",
      });
    } finally {
      setLookupBusy(false);
    }
  };

  const lookupSongLyrics = async () => {
    const { name, artist } = chart.meta;
    if (!name.trim() || !artist.trim()) {
      setToast({ kind: "error", text: "Enter the song title and artist first." });
      return;
    }
    setLookupBusy(true);
    try {
      const result = await findLyrics(artist, name);
      if (!result) {
        setToast({ kind: "error", text: "No lyrics found for that title and artist." });
        return;
      }
      if (!result.synced) {
        setToast({
          kind: "error",
          text: "Only unsynced lyrics are available, so they can't be timed automatically. Import a TTML file instead.",
        });
        return;
      }
      const lines = lrcToLyricLines(
        result.synced,
        (seconds) => timing.tickAtSeconds(seconds),
        chart.meta.offset,
      );
      if (!lines.length) {
        setToast({ kind: "error", text: "The lyric file had no usable timing." });
        return;
      }
      if (lines.length < 2) {
        setToast({
          kind: "error",
          text: `The lyrics service only returned a placeholder line ("${lines[0]?.words.map((word) => word.text).join("") ?? ""}"). Import a TTML file instead.`,
        });
        return;
      }
      history.commit((c) => writeLyricLines(c, lines));
      setInstrument("vocals");
      setToast({ kind: "info", text: `Added ${lines.length} timed lyric lines. Check the sync.` });
    } catch (cause) {
      setToast({
        kind: "error",
        text: cause instanceof Error ? cause.message : "The lyric lookup failed.",
      });
    } finally {
      setLookupBusy(false);
    }
  };

  const addBpm = () => {
    const tick = snapTick(playheadTick, chart.resolution, snap);
    if (chart.bpms.some((point) => point.tick === tick)) return;
    const bpm = timing.bpmAtTick(tick);
    history.commit((c) => {
      c.bpms = [...c.bpms, { tick, bpm }].sort((a, b) => a.tick - b.tick);
    });
  };

  const changeBpm = (tick: number, bpm: number) => {
    history.commit((c) => {
      const point = c.bpms.find((candidate) => candidate.tick === tick);
      if (point) point.bpm = bpm;
    });
  };

  const detectTempoFromAudio = () => {
    const buffer = engine.buffer;
    if (!buffer) {
      setToast({ kind: "error", text: "Import the song audio before detecting a tempo." });
      return;
    }
    const hasNotes = chart.tracks.some((entry) => entry.notes.length > 0);
    const distinctBpms = new Set(chart.bpms.map((point) => point.bpm));
    const chartBpm = chart.bpms[0]?.bpm;
    const preferredBpm =
      hasNotes && distinctBpms.size === 1 && chartBpm != null && chartBpm >= 30 && chartBpm <= 400
        ? chartBpm
        : undefined;
    const estimate = detectTempoMap(
      monoFromBuffer(buffer),
      buffer.sampleRate,
      preferredBpm ? { preferredBpm } : {},
    );
    if (!estimate) {
      setToast({
        kind: "error",
        text: "No steady tempo found. Set the BPM by hand, or try a section with a clearer beat.",
      });
      return;
    }

    if (wouldCollapseTempoMap(chart.bpms, estimate)) {
      setToast({
        kind: "info",
        text: `This chart already changes tempo across ${distinctBpms.size} different BPMs, but the audio only gave one (${formatBpm(estimate.bpm)} BPM), so its tempo map was kept. Remove the extra points first for a fresh single-tempo grid.`,
      });
      return;
    }

    const resolution = chart.resolution;
    const points: { tick: number; bpm: number }[] = [];
    let cursorTick = 0;
    let previousSeconds = 0;
    let previousBpm = estimate.sections[0]?.bpm ?? estimate.bpm;
    points.push({ tick: 0, bpm: previousBpm });
    for (const section of estimate.sections.slice(1)) {
      const advanced = ((section.startSeconds - previousSeconds) * previousBpm * resolution) / 60;
      const tick = Math.max(
        cursorTick + 1,
        Math.round((cursorTick + advanced) / resolution) * resolution,
      );
      points.push({ tick, bpm: section.bpm });
      cursorTick = tick;
      previousSeconds = section.startSeconds;
      previousBpm = section.bpm;
    }

    const capped = points.slice(0, 512);
    const empty = !hasNotes;
    history.commit((c) => {
      c.bpms = capped;
      if (empty) c.meta.offset = estimate.firstBeatSeconds;
    });
    setToast({
      kind: "info",
      text: estimate.changes
        ? `Scanned the whole track: ${formatBpm(estimate.bpm)} BPM with ${capped.length - 1} tempo change${capped.length - 1 === 1 ? "" : "s"} (strongest ${Math.round(estimate.confidence * 100)}% confidence). Check each point against the waveform.`
        : `Detected ${formatBpm(estimate.bpm)} BPM across the whole track (${Math.round(estimate.confidence * 100)}% confidence)${empty ? ` and aligned the grid to ${estimate.firstBeatSeconds.toFixed(3)}s` : preferredBpm ? ` at the chart's ${formatBpm(preferredBpm)} BPM level` : ""}. Check it against the waveform.`,
    });
  };

  const mapBeatTempoFromAudio = () => {
    const buffer = engine.buffer;
    if (!buffer) {
      setToast({ kind: "error", text: "Import the song audio before mapping a tempo." });
      return;
    }
    const hasNotes = chart.tracks.some((entry) => entry.notes.length > 0);
    const distinctBpms = new Set(chart.bpms.map((point) => point.bpm));
    const chartBpm = chart.bpms[0]?.bpm;
    const corruptMap = chart.bpms.some((point) => point.bpm < 30 || point.bpm > 400);
    const levelBpm =
      hasNotes && !corruptMap && chartBpm != null && chartBpm >= 30 && chartBpm <= 400
        ? chartBpm
        : undefined;
    const estimate = detectBeatTempoMap(
      monoFromBuffer(buffer),
      buffer.sampleRate,
      levelBpm ? { levelBpm } : {},
    );
    if (!estimate) {
      setToast({
        kind: "error",
        text: "No steady beat found. Map the tempo of a clearer section, or set the BPM by hand.",
      });
      return;
    }
    if (wouldCollapseTempoMap(chart.bpms, { sections: estimate.points })) {
      setToast({
        kind: "info",
        text: `This chart already changes tempo across ${distinctBpms.size} different BPMs, but the audio only gave one (${formatBpm(estimate.bpm)} BPM), so its tempo map was kept. Remove the extra points first for a fresh map.`,
      });
      return;
    }

    const resolution = chart.resolution;
    const anchorTick = hasNotes
      ? Math.max(
          0,
          Math.round(
            timing.tickAtSeconds(Math.max(0, estimate.firstBeatSeconds - chart.meta.offset)) /
              resolution,
          ) * resolution,
        )
      : 0;
    const points = estimate.points.map((point) => ({
      tick: anchorTick + point.beat * resolution,
      bpm: point.bpm,
    }));
    if (points[0] && points[0].tick > 0) {
      points.unshift({ tick: 0, bpm: points[0].bpm });
    }
    const empty = !hasNotes;
    history.commit((c) => {
      c.bpms = points;
      if (empty) c.meta.offset = estimate.firstBeatSeconds;
    });

    const values = points.map((point) => point.bpm);
    const low = Math.min(...values);
    const high = Math.max(...values);
    setToast({
      kind: "info",
      text: `Followed ${estimate.beatCount} beats: ${formatBpm(points[0].bpm)} BPM at the start${levelBpm ? ` (chart level ${formatBpm(levelBpm)})` : ""}${low !== high ? `, drifting between ${formatBpm(low)} and ${formatBpm(high)}` : ""}, ${points.length - 1} tempo change${points.length - 1 === 1 ? "" : "s"}. Check the grid against the waveform.`,
    });
  };

  const autoAlignChart = async (target: InstrumentId) => {
    const buffer = engine.buffer;
    if (!buffer) {
      setToast({ kind: "error", text: "Import the song audio before auto aligning." });
      return;
    }
    const name = INSTRUMENTS[target].name;
    const times = noteOnsetTimes(chart, target, timing);
    if (times.length < 4) {
      setToast({ kind: "error", text: `${name} needs at least 4 note starts to auto align.` });
      return;
    }
    setAlignBusy(true);
    try {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 30));
      const result = estimateChartOffset(monoFromBuffer(buffer), buffer.sampleRate, times);
      if (!result) {
        setToast({ kind: "error", text: "Could not read the audio, or it is too quiet to auto align." });
        return;
      }
      if (!offsetMatchIsClear(result)) {
        setToast({
          kind: "error",
          text: `No clear match for ${name} in this audio. Try another part, or set the offset by hand.`,
        });
        return;
      }
      const previous = chart.meta.offset;
      const next = Math.round(result.offsetSeconds * 1000) / 1000;
      history.commit((c) => {
        c.meta.offset = next;
      });
      const beforeMs = Math.round(previous * 1000);
      const nextMs = Math.round(next * 1000);
      const moved = nextMs - beforeMs;
      const movement =
        moved === 0
          ? `offset unchanged at ${nextMs} ms`
          : `offset moved from ${beforeMs} ms to ${nextMs} ms (${moved > 0 ? "later" : "earlier"} by ${Math.abs(moved)} ms)`;
      setToast({
        kind: "info",
        text: `Aligned to ${name}: ${movement}. Check it on the waveform.`,
      });
    } catch (cause) {
      setToast({
        kind: "error",
        text: cause instanceof Error ? `Auto align failed: ${cause.message}` : "Auto align failed.",
      });
    } finally {
      setAlignBusy(false);
    }
  };

  const removeBpm = (tick: number) => {
    if (tick <= 0) return;
    history.commit((c) => {
      c.bpms = c.bpms.filter((point) => point.tick !== tick);
    });
  };

  const addTimeSig = (numerator: number, denominator: number) => {
    const tick = snapTick(playheadTick, chart.resolution, snap);
    history.commit((c) => {
      c.timeSigs = c.timeSigs.filter((sig) => sig.tick !== tick);
      c.timeSigs = [...c.timeSigs, { tick, numerator, denominator }].sort((a, b) => a.tick - b.tick);
    });
  };

  const removeTimeSig = (tick: number) => {
    if (tick <= 0) return;
    history.commit((c) => {
      c.timeSigs = c.timeSigs.filter((sig) => sig.tick !== tick);
    });
  };

  const addSection = (text: string) => {
    const tick = snapTick(playheadTick, chart.resolution, snap);
    history.commit((c) => {
      c.events.push({ id: uid("e"), tick, text: `section ${text}` });
      c.events.sort((a, b) => a.tick - b.tick);
    });
  };

  const renameSection = (id: string, text: string) => {
    const event = chart.events.find((candidate) => candidate.id === id);
    if (!event) return;
    event.text = text;
    history.touch();
  };

  const deleteSection = (id: string) => {
    history.commit((c) => {
      c.events = c.events.filter((event) => event.id !== id);
    });
  };

  const addLyric = (text: string) => {
    const tick = snapTick(playheadTick, chart.resolution, snap);
    const length = Math.max(timing.ticksPerMeasure(tick), Math.round(chart.resolution * 2));
    history.commit((c) => addLyricLine(c, tick, text, length));
    setInstrument("vocals");
    setSelection([]);
    setToast({ kind: "info", text: `Added lyric line at ${timing.positionLabel(tick)}.` });
  };

  const editLyricLine = (line: LyricLine, text: string) => {
    history.commit((c) => setLyricLineText(c, line, text));
  };

  const removeLyricLine = (line: LyricLine) => {
    history.commit((c) => deleteLyricLine(c, line));
  };

  const applyTtml = (source: string, fileName: string) => {
    const parsed = parseTtml(source);
    if (!parsed.lines.length) throw new Error("That TTML file has no timed lyric lines.");
    const lines = ttmlToLyricLines(parsed, timing, chart.meta.offset);
    history.commit((c) => writeLyricLines(c, lines));
    setInstrument("vocals");
    setSelection([]);
    const first = lines[0]?.startTick ?? 0;
    seek(first, true);
    setDialog(null);
    setToast({
      kind: "info",
      text: `Imported ${lines.length} lyric line(s) from ${fileName}${parsed.warnings.length ? ` — ${parsed.warnings[0]}` : ""}.`,
    });
  };

  const loadImported = async (imported: ImportedSong) => {
    history.replace(withAllTracks(imported.chart));
    setProjectName(imported.chart.meta.name || "Untitled");
    setFolderName(imported.folderName || imported.chart.meta.name || "New Song");
    setSelection([]);
    setPlayheadTick(0);
    setView({ startTime: 0, pxPerSecond: 200 });
    setWelcomeDismissed(true);

    const best = INSTRUMENT_ORDER.map((id) => ({
      id,
      count: difficultiesFor(id).reduce(
        (sum, diff) => sum + (findTrack(imported.chart, id, diff)?.notes.length ?? 0),
        0,
      ),
    })).sort((a, b) => b.count - a.count)[0];
    if (best && best.count > 0) {
      setInstrument(best.id);
      if (!INSTRUMENTS[best.id].hasNotes) setDifficulty("Expert");
    }

    if (imported.audio) {
      try {
        await loadAudio(imported.audio.blob, imported.audio.name);
      } catch {
        setImportError(
          "The chart loaded, but the audio could not be decoded. Try re-importing an .ogg, .mp3 or .wav.",
        );
      }
    } else {
      setAudio(null);
      engine.stop();
      setAudioVersion((value) => value + 1);
    }
    setImportWarnings(imported.warnings);
    if (!imported.warnings.length) setDialog(null);
    setToast({
      kind: "info",
      text:
        `Loaded "${imported.chart.meta.name || imported.folderName}"` +
        `${imported.audio ? ` with ${imported.audio.name}` : " (no audio)"}.` +
        (imported.warnings.length
          ? ` ${imported.warnings.length} import warning${imported.warnings.length === 1 ? "" : "s"} — see the import dialog.`
          : ""),
    });
  };

  const openMidiChart = async (file: NamedFile, all: NamedFile[]) => {
    const buffer = await file.blob.arrayBuffer();
    const midiFile = parseMidi(buffer);
    const scan = scanMidiForChart(midiFile);
    const audioFile = pickAudioFile(all);
    const iniFile = all.find((candidate) => /(^|\/)song\.ini$/i.test(candidate.path));
    const iniText = iniFile ? await iniFile.blob.text() : null;
    setMidiScan({
      scan,
      fileName: file.path.split("/").pop() ?? "notes.mid",
      audio: audioFile
        ? { blob: audioFile.blob, name: audioFile.path.split("/").pop() ?? "audio" }
        : null,
      iniText,
      note: null,
    });
    setDialog("midi");
  };

  const openArchivedChart = async (file: NamedFile) => {
    const bytes = new Uint8Array(await file.blob.arrayBuffer());
    const pkg = readStfsPackage(bytes);
    const chartFile = pkg.files.find((entry) => /\.(mid|midi)$/i.test(entry.name));
    const dta = pkg.files.find((entry) => /\.dta$/i.test(entry.name));
    const meta = dta
      ? readSongDta(new TextDecoder().decode(dta.data))
      : { name: null, artist: null };
    const iniText =
      meta.name || meta.artist
        ? `[Song]\nname = ${meta.name ?? ""}\nartist = ${meta.artist ?? ""}\n`
        : null;
    const packageName = file.path.split("/").pop() ?? "package";
    const hasStems = pkg.files.some((entry) => /\.mogg$/i.test(entry.name));
    const note = hasStems
      ? "The audio inside is stored as per-instrument MOGG stems, which CHRT cannot mix — load the song's mp3/ogg to play along."
      : null;

    if (chartFile) {
      const copy = chartFile.data.slice();
      const midiFile = parseMidi(
        copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) as ArrayBuffer,
      );
      setMidiScan({
        scan: scanMidiForChart(midiFile),
        fileName: chartFile.name,
        audio: null,
        iniText,
        note,
      });
      setDialog("midi");
      return;
    }

    const named: NamedFile[] = pkg.files.map((entry) => ({
      path: entry.name,
      blob: new File([entry.data.slice().buffer], entry.name),
    }));
    if (named.some((entry) => /\.chart$/i.test(entry.path))) {
      await loadImported(await readSongPackageFiles(named, packageName.replace(/\.[^.]+$/, "")));
      return;
    }

    throw new Error(
      `${packageName} opened as an STFS package, but it holds no notes.chart or notes.mid.`,
    );
  };

  const applyMidiImport = async (options: MidiImportOptions) => {
    if (!midiScan) return;
    setMidiBusy(true);
    try {
      const result = buildChartFromMidi(midiScan.scan.file, options);
      if (midiScan.iniText) applyIni(result.chart, midiScan.iniText);
      const fallbackName = midiScan.fileName.replace(/\.(mid|midi)$/i, "");
      if (!result.chart.meta.name) {
        result.chart.meta.name =
          projectName && projectName !== "Untitled" ? projectName : fallbackName;
      }
      const noteTotal = result.chart.tracks.reduce((sum, entry) => sum + entry.notes.length, 0);
      const warnings = [...result.warnings];
      await loadImported({
        chart: withAllTracks(result.chart),
        warnings,
        audio: midiScan.audio,
        iniText: midiScan.iniText,
        folderName: sanitizeFolderName(result.chart.meta.name || fallbackName),
        sourceLabel: midiScan.fileName,
      });
      const packageNote = midiScan.note;
      setMidiScan(null);
      setDialog(null);
      setToast({
        kind: "info",
        text: `Imported ${noteTotal} notes${result.lyrics ? ` and ${result.lyrics} lyric events` : ""} from ${midiScan.fileName}.${warnings.length ? ` ${warnings[0]}` : ""}${packageNote ? ` ${packageNote}` : ""}`,
      });
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : "MIDI import failed.");
    } finally {
      setMidiBusy(false);
    }
  };

  const applyMidiAutoChart = async (options: MidiAutoChartOptions) => {
    if (!midiScan) return;
    setMidiBusy(true);
    setImportError(null);
    try {
      const chart = createEmptyChart();
      const fallbackName = midiScan.fileName.replace(/\.(mid|midi)$/i, "");
      chart.meta.name = projectName && projectName !== "Untitled" ? projectName : fallbackName;
      if (midiScan.iniText) applyIni(chart, midiScan.iniText);
      const charted = autoChartTrackSet(midiScan.scan.file, options.tracks, {
        resolution: chart.resolution,
        target: "Expert",
        useMidiTempo: options.useMidiTempo,
      });
      if (!charted.tracks.length) {
        throw new Error("None of those tracks could be charted — they may be empty or have no lyrics.");
      }
      if (charted.bpms.length) chart.bpms = charted.bpms;
      if (charted.timeSigs.length) chart.timeSigs = charted.timeSigs;
      writeAutoChartedTracks(chart, charted.tracks);
      if (charted.lyrics?.length) {
        chart.events.push(...charted.lyrics.map((event) => ({ ...event, id: uid("e") })));
        sortChartEvents(chart);
      }

      const noteTotal = chart.tracks.reduce((sum, entry) => sum + entry.notes.length, 0);
      const lyricTotal = chart.events.filter((event) => isLyricEvent(event.text)).length;
      const warnings = [
        ...charted.skipped.map(
          (entry) => `Skipped ${INSTRUMENTS[entry.instrument].name}: ${entry.reason}`,
        ),
        ...midiScan.scan.warnings,
      ];
      await loadImported({
        chart: withAllTracks(chart),
        warnings,
        audio: midiScan.audio,
        iniText: midiScan.iniText,
        folderName: sanitizeFolderName(chart.meta.name || fallbackName),
        sourceLabel: midiScan.fileName,
      });
      setMidiScan(null);
      setDialog(null);
      setToast({
        kind: "info",
        text: `Auto-charted ${noteTotal} notes${lyricTotal ? ` and ${lyricTotal} lyric words` : ""} from ${charted.tracks.length} track(s) in ${midiScan.fileName}. Draft chart; playtest it.`,
      });
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : "Auto-charting failed.");
    } finally {
      setMidiBusy(false);
    }
  };

  const importScore = async (file: NamedFile, all: NamedFile[] = []) => {
    const score = await readScoreFile(await file.blob.arrayBuffer());
    const fallbackName =
      file.path.split("/").pop()?.replace(/\.[^.]+$/, "") ?? "Imported score";
    const chart = createEmptyChart();
    chart.meta.name = score.title || (projectName !== "Untitled" ? projectName : fallbackName);
    chart.meta.artist = score.artist;
    chart.meta.album = score.album;

    const used = new Set<InstrumentId>();
    const requests: AutoChartTrackRequest[] = [];
    const fallbackInstruments: InstrumentId[] = [
      "guitar",
      "bass",
      "rhythm",
      "proKeys",
      "keys",
      "ghlGuitar",
      "ghlBass",
      "ghlRhythm",
    ];
    for (const track of score.tracks) {
      if (track.notes === 0 && track.lyricCount === 0) continue;
      const preferred = track.isPercussion ? "drums" : track.instrument;
      if (preferred === "vocals") {
        requests.push({ trackIndex: track.index, instrument: "vocals" });
        continue;
      }
      if (track.notes === 0) continue;
      let target: InstrumentId | null = null;
      if (preferred === "drums") {
        target = used.has("drums") ? null : "drums";
      } else if (preferred && !used.has(preferred)) {
        target = preferred;
      } else {
        target = fallbackInstruments.find((candidate) => !used.has(candidate)) ?? null;
      }
      if (!target) continue;
      used.add(target);
      requests.push({ trackIndex: track.index, instrument: target });
    }
    if (!requests.length && !score.lyricLines.length) {
      throw new Error("No tracks with notes or lyrics were found in that score.");
    }

    const charted = requests.length
      ? autoChartTrackSet(score.midi, requests, {
          resolution: chart.resolution,
          target: "Expert",
        })
      : { tracks: [], bpms: [], timeSigs: [], skipped: [] };
    const results = charted.tracks;
    if (!results.length && !score.lyricLines.length) {
      throw new Error("That score had no tracks that could be converted.");
    }

    if (charted.bpms.length) chart.bpms = charted.bpms;
    if (charted.timeSigs.length) chart.timeSigs = charted.timeSigs;
    writeAutoChartedTracks(chart, results);
    if (charted.lyrics?.length && !chart.events.some((event) => isLyricEvent(event.text))) {
      chart.events.push(...charted.lyrics.map((event) => ({ ...event, id: uid("e") })));
      sortChartEvents(chart);
    }

    const scale = chart.resolution / 960;
    for (const section of score.sections) {
      chart.events.push({
        id: uid("e"),
        tick: Math.round(section.tick * scale),
        text: section.text,
      });
    }
    const hasVocalResults = results.some((entry) => isVocalPartInstrument(entry.instrument));
    if (
      score.lyricLines.length &&
      !hasVocalResults &&
      !chart.events.some((event) => isLyricEvent(event.text))
    ) {
      writeLyricLines(
        chart,
        score.lyricLines.map((line) => ({
          startTick: Math.round(line.startTick * scale),
          endTick: Math.round(line.endTick * scale),
          words: line.words.map((word) => ({
            tick: Math.round(word.tick * scale),
            text: word.text,
          })),
        })),
      );
    }

    const audioFile = pickAudioFile(all);
    const iniFile = all.find((candidate) => /(^|\/)song\.ini$/i.test(candidate.path));
    let iniText: string | null = null;
    if (iniFile) {
      iniText = await iniFile.blob.text();
      applyIni(chart, iniText);
    }

    const warnings = [
      ...score.warnings,
      ...charted.skipped.map(
        (entry) => `Skipped ${INSTRUMENTS[entry.instrument].name}: ${entry.reason}`,
      ),
    ];
    const audioName = audioFile ? audioFile.path.split("/").pop() ?? "audio" : null;
    await loadImported({
      chart: withAllTracks(chart),
      warnings,
      audio: audioFile && audioName ? { blob: audioFile.blob, name: audioName } : null,
      iniText,
      folderName: sanitizeFolderName(chart.meta.name),
      sourceLabel: file.path.split("/").pop() ?? "score",
    });
    setDialog(null);
    const converted = results.map((entry) => INSTRUMENTS[entry.instrument].name);
    if (score.lyricLines.length > 0 && !converted.includes("Vocals")) converted.push("Vocals");
    setToast({
      kind: "info",
      text: `Imported ${file.path.split("/").pop()} — ${converted.join(", ")}.${audioName ? ` Audio: ${audioName}.` : " No audio next to the tab, so playback uses the guide track."} Draft chart; playtest it.`,
    });
  };

  const handleFiles = async (files: NamedFile[]) => {
    setImportBusy(true);
    setImportError(null);
    setImportWarnings([]);
    try {
      const project = files.find((file) => /\.chrt$/i.test(file.path));
      if (project) {
        const parsed = parseProject(await project.blob.text());
        await loadImported({
          chart: withAllTracks(parsed.chart),
          warnings: [],
          audio: null,
          iniText: null,
          folderName: parsed.chart.meta.name || "New Song",
          sourceLabel: project.path,
        });
        return;
      }

      const archived = await findArchivedPackage(files);
      if (archived) {
        await openArchivedChart(archived);
        return;
      }

      const zip = files.find((file) => /\.zip$/i.test(file.path));
      if (zip) {
        const zipFile = new File([zip.blob], zip.path.split("/").pop() ?? "song.zip");
        const inner = await collectZipFiles(zipFile);
        const midiInside = inner.find((file) => isMidiFile(file.path));
        if (midiInside) {
          await openMidiChart(midiInside, inner);
          return;
        }
        const scoreInside = inner.find((file) => isScoreFile(file.path));
        if (scoreInside) {
          await importScore(scoreInside, inner);
          return;
        }
        const imported = await readSongPackageFiles(inner, zipFile.name.replace(/\.zip$/i, ""));
        await loadImported(imported);
        return;
      }

      const midiFile = files.find((file) => isMidiFile(file.path));
      if (midiFile) {
        await openMidiChart(midiFile, files);
        return;
      }

      const scoreFile = files.find((file) => isScoreFile(file.path));
      if (scoreFile) {
        await importScore(scoreFile, files);
        return;
      }

      const xmlFile = files.find((file) => /\.xml$/i.test(file.path));
      if (xmlFile) {
        const text = await xmlFile.blob.text();
        if (/<score-(partwise|timewise)\b/i.test(text)) {
          await importScore(xmlFile, files);
          return;
        }
        applyTtml(text, xmlFile.path.split("/").pop() ?? "lyrics.xml");
        return;
      }

      if (files.some((file) => /\.chart$/i.test(file.path))) {
        const imported = await readSongPackageFiles(files, projectName);
        const lyricFile = files.find((file) => isTtmlFile(file.path));
        if (lyricFile) {
          const parsed = parseTtml(await lyricFile.blob.text());
          const lines = ttmlToLyricLines(
            parsed,
            Timing.fromChart(imported.chart),
            imported.chart.meta.offset,
          );
          if (lines.length) {
            writeLyricLines(imported.chart, lines);
            imported.warnings.push(...parsed.warnings);
          }
        }
        await loadImported(imported);
        return;
      }

      const lyricFile = files.find((file) => isTtmlFile(file.path));
      if (lyricFile) {
        applyTtml(await lyricFile.blob.text(), lyricFile.path.split("/").pop() ?? "lyrics.ttml");
        return;
      }

      const audioFile = files.find((file) => isAudioFile(file.path));
      if (audioFile) {
        await loadAudio(audioFile.blob, audioFile.path.split("/").pop() ?? "audio");
        setWelcomeDismissed(true);
        setDialog(null);
        setToast({
          kind: "info",
          text: `Audio loaded: ${engine.name} (${engine.duration.toFixed(1)}s). Set the BPM on the Tempo tab to get a beat grid.`,
        });
        return;
      }

      const packaged = files.find((file) => /\.(pkg|con)$/i.test(file.path));
      if (packaged) {
        throw new Error(
          /^\s*\x7fPKG/i.test(await packaged.blob.slice(0, 4).text())
            ? "PS3 .pkg files are encrypted with per-song EDAT keys, so the chart inside cannot be read without the console. Unpack the song on the PS3 side (or grab the CON version) and import that instead."
            : "That .con package could not be read: its table is missing or the payload is encrypted. CHRT can open unencrypted STFS packages (Rock Band Network downloads); otherwise unpack the song to a folder with notes.chart or notes.mid.",
        );
      }

      throw new Error("Nothing importable was found. Drop a song folder, .zip, .chart, .chrt or audio file.");
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : "Import failed.");
    } finally {
      setImportBusy(false);
    }
  };

  const removeAudio = () => {
    engine.dispose();
    setAudio(null);
    setPlaying(false);
    setAudioVersion((value) => value + 1);
    setToast({ kind: "info", text: "Audio removed. The chart is unchanged." });
  };

  const newProject = () => {
    if (totalNotes > 0 && !window.confirm("Start a new chart? The current chart will be replaced.")) {
      return;
    }
    const fresh = withAllTracks(createEmptyChart());
    history.replace(fresh);
    engine.dispose();
    setAudio(null);
    setAudioVersion((value) => value + 1);
    setInstrument("guitar");
    setDifficulty("Expert");
    setSelection([]);
    setPlayheadTick(0);
    setView({ startTime: 0, pxPerSecond: 200 });
    setProjectName("Untitled");
    setFolderName("New Song");
    setWelcomeDismissed(false);
    setImportWarnings([]);
    setMidiScan(null);
    setToast({ kind: "info", text: "New project." });
  };

  const applyAutoChart = (payload: AutoChartPayload) => {
    const isVocals = payload.instrument === "vocals";
    const movedNotes = isVocals ? payload.harmonyNotes ?? [] : [];
    let incomingEvents = payload.events;
    history.commit((c) => {
      if (isVocals) {
        const target = ensureTrack(c, "vocals", "Expert");
        const notes = payload.notes.map((note) => ({ ...note, id: uid() }));
        target.notes = payload.replace ? notes : [...target.notes, ...notes];
        sortNotes(target.notes);
        const movedTicks = new Set(movedNotes.map((note) => Math.round(note.tick)));
        const leadTicks = new Set(payload.notes.map((note) => Math.round(note.tick)));
        const movedOnlyTicks = new Set([...movedTicks].filter((tick) => !leadTicks.has(tick)));
        incomingEvents = buildVocalTrackEvents(payload.events, payload.notes, {
          resolution: c.resolution,
          dropTicks: movedOnlyTicks,
        });
        if (movedNotes.length) {
          const harm1Events = buildVocalTrackEvents(payload.events, payload.notes, {
            resolution: c.resolution,
            dropTicks: movedOnlyTicks,
            coverNotes: movedNotes,
          });
          const harm2Events = buildVocalTrackEvents(payload.events, movedNotes, {
            resolution: c.resolution,
            onlyTicks: movedTicks,
            hiddenTicks: new Set([...movedTicks].filter((tick) => leadTicks.has(tick))),
          });
          for (const [instrument, source, sourceEvents] of [
            ["harm1", payload.notes, harm1Events],
            ["harm2", movedNotes, harm2Events],
          ] as const) {
            const harmony = ensureTrack(c, instrument, "Expert");
            const harmonyNotes = source.map((note) => ({ ...note, id: uid() }));
            harmony.notes = payload.replace
              ? harmonyNotes
              : [...harmony.notes, ...harmonyNotes];
            sortNotes(harmony.notes);
            if (sourceEvents.length) {
              const harmonyEvents = sourceEvents.map((event) => ({ ...event, id: uid("e") }));
              harmony.events = payload.replace
                ? harmonyEvents
                : [...harmony.events, ...harmonyEvents];
            }
          }
        }
      } else {
        for (const difficulty of DIFFICULTIES) {
          const target = ensureTrack(c, payload.instrument, difficulty);
          const notes = payload.difficulties[difficulty].map((note) => ({ ...note, id: uid() }));
          target.notes = payload.replace ? notes : [...target.notes, ...notes];
          sortNotes(target.notes);
        }
      }
      if (incomingEvents.length) {
        const hasIncomingLyrics = payload.events.some((event) => isLyricEvent(event.text));
        if (payload.replace && hasIncomingLyrics) {
          c.events = c.events.filter(
            (event) => !phraseMarker(event.text) && !isLyricEvent(event.text),
          );
        }
        c.events.push(...incomingEvents.map((event) => ({ ...event, id: uid("e") })));
        sortChartEvents(c);
      }
      if (payload.applyTempo && payload.bpms.length) {
        c.bpms = payload.bpms;
        c.timeSigs = payload.timeSigs;
      }
    });
    setInstrument(payload.instrument);
    setDifficulty("Expert");
    setSelection([]);
    const lyricWordCount = incomingEvents.filter((event) => isLyricEvent(event.text)).length;
    const movedText = movedNotes.length
      ? ` ${movedNotes.length} overlapping notes moved to Harmony 2.`
      : "";
    setToast({
      kind: "info",
      text: isVocals
        ? `Auto-charted vocals from "${payload.trackName}" — ${payload.notes.length} pitch notes${lyricWordCount ? ` and ${lyricWordCount} lyric words` : ""}.${movedText} It's a draft — playtest it.`
        : `Auto-charted ${payload.notes.length} Expert notes as ${INSTRUMENTS[payload.instrument].name} from "${payload.trackName}"${lyricWordCount ? ` with ${lyricWordCount} lyric words from the file` : ""} and derived Hard, Medium and Easy. It's a draft — playtest it.`,
    });
  };

  const keyRef = useRef<{
    undo(): void;
    redo(): void;
    togglePlay(): void;
    deleteSelection(): void;
    clearSelection(): void;
    selectAll(): void;
    seek(tick: number): void;
    stepSelection(tick: number, row: number): void;
    placeNote(lane: number): void;
    toggleOpen(): void;
    cycleForce(): void;
    addStarPower(): void;
    hasSelection: boolean;
    playheadTick: number;
    resolution: number;
    snap: number;
    measureTicks: number;
    endTick: number;
    dialogOpen: boolean;
    closeDialog(): void;
  } | null>(null);

  keyRef.current = {
    undo: history.undo,
    redo: history.redo,
    togglePlay,
    deleteSelection,
    clearSelection: () => setSelection([]),
    selectAll: () => setSelection(track.notes.map((note) => note.id)),
    seek,
    stepSelection: nudgeSelection,
    placeNote,
    toggleOpen: toggleOpenNote,
    cycleForce,
    addStarPower,
    hasSelection: selection.length > 0,
    playheadTick,
    resolution: chart.resolution,
    snap,
    measureTicks: timing.ticksPerMeasure(playheadTick),
    endTick: lastTick,
    dialogOpen: dialog !== null,
    closeDialog: () => setDialog(null),
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const actions = keyRef.current;
      if (!actions) return;

      if (actions.dialogOpen) {
        if (event.key === "Escape") {
          event.preventDefault();
          actions.closeDialog();
        }
        return;
      }

      const element = event.target as HTMLElement | null;
      if (
        element &&
        (element.tagName === "INPUT" ||
          element.tagName === "TEXTAREA" ||
          element.tagName === "SELECT" ||
          element.isContentEditable)
      ) {
        return;
      }
      const key = event.key;
      const mod = event.ctrlKey || event.metaKey;

      if (mod && key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) actions.redo();
        else actions.undo();
        return;
      }
      if (mod && key.toLowerCase() === "y") {
        event.preventDefault();
        actions.redo();
        return;
      }
      if (mod && key.toLowerCase() === "a") {
        event.preventDefault();
        actions.selectAll();
        return;
      }
      if (key === " ") {
        event.preventDefault();
        actions.togglePlay();
        return;
      }
      if (key === "Delete" || key === "Backspace") {
        if (actions.hasSelection) {
          event.preventDefault();
          actions.deleteSelection();
        }
        return;
      }
      if (key === "Escape") {
        actions.clearSelection();
        return;
      }
      if (key === "Home") {
        actions.seek(0);
        return;
      }
      if (key === "End") {
        actions.seek(actions.endTick);
        return;
      }
      if (/^[1-6]$/.test(key)) {
        event.preventDefault();
        actions.placeNote(Number(key) - 1);
        return;
      }
      if (key === "o" || key === "O") {
        actions.toggleOpen();
        return;
      }
      if (key === "t" || key === "T") {
        actions.cycleForce();
        return;
      }
      if (key === "p" || key === "P") {
        actions.addStarPower();
        return;
      }
      if (key === "ArrowLeft" || key === "ArrowRight") {
        event.preventDefault();
        const direction = key === "ArrowRight" ? 1 : -1;
        if (actions.hasSelection) {
          actions.stepSelection(direction * snapTicks(actions.resolution, actions.snap), 0);
        } else {
          const step = event.shiftKey ? actions.measureTicks : snapTicks(actions.resolution, actions.snap);
          actions.seek(actions.playheadTick + direction * step);
        }
        return;
      }
      if (key === "ArrowUp" || key === "ArrowDown") {
        if (!actions.hasSelection) return;
        event.preventDefault();
        actions.stepSelection(0, key === "ArrowUp" ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const zoomIn = () =>
    setView((current) => ({ startTime: current.startTime, pxPerSecond: Math.min(2400, current.pxPerSecond * 1.3) }));
  const zoomOut = () =>
    setView((current) => ({ startTime: current.startTime, pxPerSecond: Math.max(40, current.pxPerSecond / 1.3) }));

  const showWelcome = !hasContent && !welcomeDismissed;

  return (
    <div className="app">
      <TopBar
        projectName={projectName}
        onProjectNameChange={(name) => {
          setProjectName(name);
          updateMeta({ name });
        }}
        onNew={newProject}
        onImport={() => {
          setImportError(null);
          setImportWarnings([]);
          setDialog("import");
        }}
        onAutoChart={() => setDialog("auto")}
        onExport={() => setDialog("export")}
        onHelp={() => setDialog("help")}
        onUndo={history.undo}
        onRedo={history.redo}
        canUndo={history.canUndo}
        canRedo={history.canRedo}
        audioName={audio?.name ?? ""}
      />

      <Toolbar
        engine={engine}
        timing={timing}
        offsetSeconds={chart.meta.offset}
        playheadTick={playheadTick}
        playing={playing}
        hasAudio={Boolean(audio)}
        onPlayToggle={togglePlay}
        onStop={stop}
        onGoStart={() => seek(0)}
        snap={snap}
        onSnapChange={setSnap}
        zoomIn={zoomIn}
        zoomOut={zoomOut}
        zoomLabel={`${Math.round(view.pxPerSecond)} px/s`}
        follow={follow}
        onFollowChange={setFollow}
        rate={rate}
        onRateChange={setRate}
        volume={volume}
        onVolumeChange={setVolume}
      />

      <main className="workspace">
        <Sidebar
          chart={chart}
          instrument={instrument}
          difficulty={difficulty}
          track={track}
          onInstrumentChange={(id) => {
            setInstrument(id);
            if (!INSTRUMENTS[id].hasNotes) setDifficulty("Expert");
            setSelection([]);
          }}
          onDifficultyChange={(value) => {
            setDifficulty(value);
            setSelection([]);
          }}
          onReduceFromExpert={reduceFromExpert}
          onClearTrack={clearTrack}
          onSuggestStarPower={suggestStarPowerPhrases}
          onClearStarPowerSkips={clearStarPowerSkips}
        />

        <section className="editor">
          <div className="editor-main">
            <Timeline
              chart={chart}
              track={track}
              instrument={INSTRUMENTS[instrument]}
              timing={timing}
              view={view}
              onViewChange={setView}
              onWidthChange={setViewportWidth}
              playheadTick={playheadTick}
              selection={selection}
              snap={snap}
              engine={engine}
              audioVersion={audioVersion}
              follow={follow}
              actions={actions}
            />
            <SongMap
              chart={chart}
              track={track}
              instrument={INSTRUMENTS[instrument]}
              timing={timing}
              playheadTick={playheadTick}
              view={view}
              engine={engine}
              onSeek={(tick) => seek(tick, false)}
            />
          </div>

          {showWelcome && (
            <div className="welcome">
              <div className="welcome-card">
                <p className="eyebrow">CLONE HERO CHART EDITOR</p>
                <h2>Chart something worth playing.</h2>
                <p className="welcome-sub">
                  Import a song folder or a Rock Band <code>notes.mid</code>, edit every instrument,
                  add lyrics from a TTML file, or start from an empty grid. Everything runs locally.
                </p>
                <div className="welcome-actions">
                  <Button variant="primary" onClick={() => setDialog("import")}>
                    Import a song
                  </Button>
                  <Button onClick={() => setDialog("auto")}>Auto-chart a MIDI</Button>
                  <Button variant="ghost" onClick={() => setWelcomeDismissed(true)}>
                    Start blank
                  </Button>
                </div>
                <ul className="welcome-points">
                  <li>
                    <strong>notes.chart and notes.mid</strong> in, Clone Hero packages out — guitar,
                    keys, 6-fret, drums and vocals.
                  </li>
                  <li>
                    <strong>Grid editing</strong> with snap, sustains, chords, open notes, star power
                    and practice sections.
                  </li>
                  <li>
                    <strong>Difficulty reductions</strong> built from the community's charting rules.
                  </li>
                </ul>
              </div>
            </div>
          )}
        </section>

        <Inspector
          chart={chart}
          track={track}
          timing={timing}
          playheadTick={playheadTick}
          selectedNotes={selectedNotes}
          songLength={songLength}
          audioName={audio?.name ?? ""}
          onMetaChange={updateMeta}
          onOffsetChangeMs={(ms) => updateMeta({ offset: ms / 1000 })}
          onAutoAlign={(target) => void autoAlignChart(target)}
          alignBusy={alignBusy}
          onBpmChange={changeBpm}
          onBpmRemove={removeBpm}
          onBpmAdd={addBpm}
          onDetectTempo={detectTempoFromAudio}
          onMapTempo={mapBeatTempoFromAudio}
          hasAudio={Boolean(audio)}
          onTimeSigAdd={addTimeSig}
          onTimeSigRemove={removeTimeSig}
          onSectionAdd={addSection}
          onSectionRename={renameSection}
          onSectionDelete={deleteSection}
          onSeek={(tick) => seek(tick)}
          onSetPreviewStart={() => updateMeta({ previewStart: timing.secondsAtTick(playheadTick) })}
          onSetPreviewEnd={() => updateMeta({ previewEnd: timing.secondsAtTick(playheadTick) })}
          onNoteForce={setNoteForce}
          onToggleCymbal={toggleCymbal}
          onToggleDoubleKick={toggleDoubleKick}
          onNoteDynamic={setNoteDynamic}
          onMakeOpen={makeOpen}
          onDeleteSelection={deleteSelection}
          onLyricLineText={(line, text) => editLyricLine(line, text)}
          onLyricAdd={addLyric}
          onLyricDelete={removeLyricLine}
          onLyricSeek={(tick) => seek(tick)}
          onImportLyrics={() => {
            setImportError(null);
            setImportWarnings([]);
            setDialog("import");
          }}
          onLookupSong={() => void lookupSongInfo()}
          onLookupLyrics={() => void lookupSongLyrics()}
          lookupBusy={lookupBusy}
          coverUrl={cover?.url ?? null}
          onImportAudio={() => {
            setImportError(null);
            setDialog("import");
          }}
          onRemoveAudio={removeAudio}
        />
      </main>

      <footer className="statusbar">
        <span>
          {INSTRUMENTS[instrument].hasNotes
            ? `${INSTRUMENTS[instrument].name} · ${difficulty}`
            : INSTRUMENTS[instrument].name}
        </span>
        <span className="dot">•</span>
        <span>
          {INSTRUMENTS[instrument].hasNotes
            ? `${track.notes.length} notes`
            : `${lyricLines(chart).length} lyric line${lyricLines(chart).length === 1 ? "" : "s"}`}
        </span>
        <span className="dot">•</span>
        <span>{selection.length ? `${selection.length} selected` : "nothing selected"}</span>
        <span className="dot">•</span>
        <span className="mono">{chart.resolution} PPQ</span>
        <span className="status-spacer" />
        <span className="status-hint">
          Space play · 1–5 place notes · Del delete · Ctrl+Z undo · Ctrl+wheel zoom
        </span>
      </footer>

      {dialog === "import" && (
        <ImportDialog
          onClose={() => setDialog(null)}
          onFiles={(files) => void handleFiles(files)}
          busy={importBusy}
          error={importError}
          warnings={importWarnings}
        />
      )}

      {dialog === "midi" && midiScan && (
        <MidiImportDialog
          scan={midiScan.scan}
          fileName={midiScan.fileName}
          audioName={midiScan.audio?.name ?? ""}
          busy={midiBusy}
          onClose={() => {
            setDialog(null);
            setMidiScan(null);
          }}
          onImport={(options) => void applyMidiImport(options)}
          onAutoChart={(options) => void applyMidiAutoChart(options)}
        />
      )}

      {dialog === "auto" && (
        <AutoChartDialog
          onClose={() => setDialog(null)}
          onApply={applyAutoChart}
          defaultInstrument={instrument}
          resolution={chart.resolution}
        />
      )}

      {dialog === "export" && (
        <ExportDialog
          chart={chart}
          folderName={folderName}
          onFolderNameChange={setFolderName}
          audio={audio}
          cover={cover}
          songLength={songLength}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog === "help" && <HelpDialog onClose={() => setDialog(null)} />}

      {toast && (
        <div className={`toast ${toast.kind === "error" ? "toast-error" : ""}`}>
          <span>{toast.text}</span>
          <button className="icon-btn tiny" onClick={() => setToast(null)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

async function findArchivedPackage(files: NamedFile[]): Promise<NamedFile | null> {
  const candidates = files.filter(
    (file) => !/\.(mid|midi|chart|ini|zip|chrt|ogg|mp3|wav|opus|m4a|flac|ttml|xml|json|txt)$/i.test(file.path),
  );
  for (const file of candidates) {
    if (file.blob.size < 0x1000) continue;
    const head = new Uint8Array(await file.blob.slice(0, 4).arrayBuffer());
    if (isStfsPackage(head)) return file;
  }
  return null;
}

function writeAutoChartedTracks(
  chart: Chart,
  entries: { instrument: InstrumentId; notes: Note[]; events?: ChartEvent[] }[],
): void {
  const activeTiming = Timing.fromChart(chart);
  for (const entry of entries) {
    if (entry.instrument === "vocals") {
      if (entry.events?.length) {
        chart.events.push(...entry.events.map((event) => ({ ...event, id: uid("e") })));
      }
      if (entry.notes.length) {
        ensureTrack(chart, "vocals", "Expert").notes = entry.notes.map((note) => ({
          ...note,
          id: uid(),
        }));
      }
      continue;
    }
    if (isHarmonyInstrument(entry.instrument)) {
      const target = ensureTrack(chart, entry.instrument, "Expert");
      target.notes = entry.notes.map((note) => ({ ...note, id: uid() }));
      target.events = sortChartEventList(
        (entry.events ?? []).map((event) => ({ ...event, id: uid("e") })),
      );
      continue;
    }
    ensureTrack(chart, entry.instrument, "Expert").notes = entry.notes.map((note) => ({
      ...note,
      id: uid(),
    }));
    for (const difficulty of ["Hard", "Medium", "Easy"] as Difficulty[]) {
      const reduced = simplifyNotesFor(entry.instrument, entry.notes, difficulty, {
        resolution: chart.resolution,
        bpmAtTick: (tick) => activeTiming.bpmAtTick(tick),
      });
      ensureTrack(chart, entry.instrument, difficulty).notes = reduced.map((note) => ({
        ...note,
        id: uid(),
      }));
    }
  }
  sortChartEvents(chart);
}

function normalizeTrackNotes(track: { notes: Note[] }) {
  const byKey = new Map<string, Note>();
  for (const note of track.notes) {
    const key = `${note.tick}:${note.type}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, note);
      continue;
    }
    if (note.length > existing.length) byKey.set(key, note);
  }
  track.notes = [...byKey.values()];
  sortNotes(track.notes);

  const nextTickByLane = new Map<number, number>();
  for (let i = track.notes.length - 1; i >= 0; i--) {
    const note = track.notes[i];
    const next = nextTickByLane.get(note.type);
    if (next != null && note.length > 0) {
      note.length = Math.max(0, Math.min(note.length, next - note.tick - 1));
    }
    nextTickByLane.set(note.type, note.tick);
  }
}
