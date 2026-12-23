import { useMemo, useState } from "react";
import type { Chart, InstrumentId } from "../../core/types";
import { INSTRUMENTS, INSTRUMENT_ORDER, isHarmonyInstrument } from "../../core/types";
import { hasLyrics, isLyricEvent } from "../../core/lyrics";
import { writeMidi } from "../../core/midiWrite";
import { isDesktop, revealSavedFile } from "../../desktop";
import {
  audioExportName,
  audioExtension,
  buildChartFile,
  buildIniFile,
  buildSongZip,
  downloadBlob,
  downloadText,
  filterChartInstruments,
  sanitizeFolderName,
  type SongAudio,
} from "../../io/package";
import { Button, Field, Modal } from "../ui";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ExportDialog({
  chart,
  folderName,
  onFolderNameChange,
  audio,
  cover,
  songLength,
  onClose,
}: {
  chart: Chart;
  folderName: string;
  onFolderNameChange(name: string): void;
  audio: SongAudio | null;
  cover: { blob: Blob; url: string; name: string } | null;
  songLength: number;
  onClose(): void;
}) {
  const [name, setName] = useState(folderName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsMidi = chart.tracks.some(
    (track) =>
      (track.instrument === "proKeys" ||
        track.instrument === "vocals" ||
        isHarmonyInstrument(track.instrument)) &&
      (track.notes.length > 0 ||
        (isHarmonyInstrument(track.instrument) && track.events.some((event) => isLyricEvent(event.text)))),
  );
  const [includeMidi, setIncludeMidi] = useState(needsMidi);
  const [includeAudio, setIncludeAudio] = useState(true);
  const [includeArt, setIncludeArt] = useState(true);
  const [savedPath, setSavedPath] = useState<string | null>(null);

  const available = useMemo(() => {
    const ids = INSTRUMENT_ORDER.filter((id) =>
      chart.tracks.some(
        (track) =>
          track.instrument === id &&
          (track.notes.length > 0 ||
            (isHarmonyInstrument(id) && track.events.some((event) => isLyricEvent(event.text)))),
      ),
    );
    if (hasLyrics(chart) && !ids.includes("vocals")) ids.push("vocals");
    return ids;
  }, [chart]);
  const [included, setIncluded] = useState<InstrumentId[]>(available);

  const toggleInstrument = (id: InstrumentId) =>
    setIncluded((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );

  const exportChart = useMemo(
    () => filterChartInstruments(chart, included),
    [chart, included],
  );

  const audioForExport = includeAudio ? audio : null;
  const coverForExport = includeArt ? cover : null;
  const stemmed = Boolean(audio && audio.stems && audio.stems.length > 1);
  const audioSummary = audio
    ? stemmed
      ? `${audio.stems!.length} stems`
      : `song.${audioExtension(audio.name)}`
    : "song.ogg";
  const chartText = useMemo(
    () => buildChartFile(exportChart, audioExportName(audioForExport)),
    [exportChart, audioForExport],
  );
  const iniText = useMemo(() => buildIniFile(exportChart, songLength), [exportChart, songLength]);
  const midiBytes = useMemo(() => writeMidi(exportChart), [exportChart]);
  const safeName = sanitizeFolderName(name);

  const totalNotes = exportChart.tracks.reduce((sum, track) => sum + track.notes.length, 0);
  const chartedInstruments = [
    ...new Set(
      exportChart.tracks
        .filter((track) => track.notes.length > 0)
        .map((track) => INSTRUMENTS[track.instrument].name),
    ),
  ];
  const warnings: string[] = [];
  if (!audioForExport) {
    warnings.push(
      audio
        ? "Audio is left out of this export — Clone Hero will show the song without sound."
        : "No audio loaded — the zip will only contain notes.chart and song.ini.",
    );
  }
  if (totalNotes === 0) warnings.push("No notes charted yet.");
  if (!exportChart.tracks.some((track) => track.instrument === "guitar" && track.notes.length > 0)) {
    warnings.push("No guitar notes in this export; Clone Hero will show this song without a guitar chart.");
  }
  if (needsMidi && !includeMidi) {
    warnings.push(
      "Pro Keys and vocal/harmony notes are only written to notes.mid. Turn on Also write notes.mid or they are left out of this export.",
    );
  }

  const downloadZip = async () => {
    setBusy(true);
    setError(null);
    try {
      const blob = await buildSongZip({
        chart: exportChart,
        folderName: safeName,
        audio: audioForExport,
        songLengthSeconds: songLength,
        includeMidi,
        cover: coverForExport ? { blob: coverForExport.blob, name: coverForExport.name } : null,
      });
      const path = await downloadBlob(`${safeName}.zip`, blob);
      if (path) setSavedPath(path);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not build the zip.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Export song"
      subtitle="Writes a Clone Hero-ready folder."
      onClose={onClose}
      wide
      footer={
        <>
          <span className="footer-note" title={savedPath ?? undefined}>
            {savedPath ? "Saved ✓" : "Test in Clone Hero before sharing."}
          </span>
          <div className="footer-actions">
            {savedPath && isDesktop() && (
              <Button variant="ghost" onClick={() => void revealSavedFile(savedPath)}>
                Show in folder
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button variant="primary" onClick={downloadZip} disabled={busy}>
              {busy ? "Packing…" : isDesktop() ? "Save .zip…" : "Download .zip"}
            </Button>
          </div>
        </>
      }
    >
      <div className="export-grid">
        <div>
          <Field label="Folder name" hint="Clone Hero shows each folder as one song entry.">
            <input
              className="input"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                onFolderNameChange(event.target.value);
              }}
            />
          </Field>

          <fieldset className="export-options">
            <legend>What goes in the folder</legend>
            <div className="chip-row">
              {available.length === 0 && <span className="muted small">Nothing charted yet.</span>}
              {available.map((id) => {
                const on = included.includes(id);
                return (
                  <label key={id} className={`chip ${on ? "is-on" : ""}`}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => toggleInstrument(id)}
                    />
                    <span>{INSTRUMENTS[id].name}</span>
                  </label>
                );
              })}
            </div>
            <label className={`check-row ${audio ? "" : "is-muted"}`}>
              <input
                type="checkbox"
                checked={includeAudio && Boolean(audio)}
                disabled={!audio}
                onChange={(event) => setIncludeAudio(event.target.checked)}
              />
              <span>
                Song audio <span className="muted">({audioSummary})</span>
              </span>
            </label>
            <label className={`check-row ${cover ? "" : "is-muted"}`}>
              <input
                type="checkbox"
                checked={includeArt && Boolean(cover)}
                disabled={!cover}
                onChange={(event) => setIncludeArt(event.target.checked)}
              />
              <span>
                Album art <span className="muted">(album.png)</span>
              </span>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={includeMidi}
                onChange={(event) => setIncludeMidi(event.target.checked)}
              />
              <span>
                Also write <code>notes.mid</code>
                <span className="muted"> — Clone Hero loads the MIDI instead of the chart when both are present.</span>
              </span>
            </label>
            <p className="panel-note">
              Unchecked instruments are dropped from notes.chart, notes.mid and the{" "}
              <code>diff_*</code> ratings in song.ini. Clone Hero reads the folder name, so rename
              only if you want a different in-game title.
            </p>
          </fieldset>

          <ul className="export-files">
            <li>
              <span className="file-name">notes.chart</span>
              <span className="file-size">{formatBytes(new Blob([chartText]).size)}</span>
            </li>
            <li>
              <span className="file-name">song.ini</span>
              <span className="file-size">{formatBytes(new Blob([iniText]).size)}</span>
            </li>
            {includeMidi && (
              <li>
                <span className="file-name">notes.mid</span>
                <span className="file-size">{formatBytes(midiBytes.byteLength)}</span>
              </li>
            )}
            {coverForExport && (
              <li>
                <span className="file-name">album.png</span>
                <span className="file-size">{formatBytes(coverForExport.blob.size)}</span>
              </li>
            )}
            {includeAudio &&
              (stemmed && audio?.stems ? (
                audio.stems.map((stem) => (
                  <li key={stem.name}>
                    <span className="file-name">{stem.name}</span>
                    <span className="file-size">{formatBytes(stem.blob.size)}</span>
                  </li>
                ))
              ) : (
                <li>
                  <span className="file-name">{audio ? audioExportName(audio) : "song.ogg (missing)"}</span>
                  <span className="file-size">{audio ? formatBytes(audio.blob.size) : "—"}</span>
                </li>
              ))}
          </ul>

          <div className="button-row wrap">
            <Button
              variant="subtle"
              onClick={async () => {
                const path = await downloadText("notes.chart", chartText);
                if (path) setSavedPath(path);
              }}
            >
              notes.chart
            </Button>
            <Button
              variant="subtle"
              onClick={async () => {
                const path = await downloadText("song.ini", iniText);
                if (path) setSavedPath(path);
              }}
            >
              song.ini
            </Button>
            <Button
              variant="subtle"
              onClick={async () => {
                const path = await downloadBlob(
                  "notes.mid",
                  new Blob([midiBytes], { type: "audio/midi" }),
                );
                if (path) setSavedPath(path);
              }}
            >
              notes.mid
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                void navigator.clipboard?.writeText(chartText);
              }}
            >
              Copy chart text
            </Button>
          </div>

          {error && <p className="warning">{error}</p>}
          {warnings.length > 0 && (
            <div className="warning">
              <strong>Before you drop this in Clone Hero</strong>
              <ul>
                {warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="export-summary">
          <h4>Chart summary</h4>
          <dl className="stat-grid">
            <div>
              <dt>Notes</dt>
              <dd>{totalNotes}</dd>
            </div>
            <div>
              <dt>Sections</dt>
              <dd>{chart.events.filter((event) => /^section\s+/i.test(event.text)).length}</dd>
            </div>
            <div>
              <dt>Instruments</dt>
              <dd className="small">{chartedInstruments.join(", ") || "none"}</dd>
            </div>
            <div>
              <dt>Length</dt>
              <dd className="small">{Math.round(songLength)}s</dd>
            </div>
          </dl>
          <pre className="chart-preview">{chartText.slice(0, 900)}{chartText.length > 900 ? "\n…" : ""}</pre>
        </div>
      </div>
    </Modal>
  );
}
