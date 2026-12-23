import { useEffect, useRef, useState } from "react";
import type { AudioEngine } from "../audio/engine";
import { pickPeakLevel } from "../audio/engine";
import { formatBpm, snapTick, type Timing } from "../core/timing";
import { findPlacementTick } from "../core/placement";
import type { Chart, InstrumentDef, Note, Track } from "../core/types";
import {
  VOCAL_MAX_PITCH,
  VOCAL_MIN_PITCH,
  isBlackKey,
  isHarmonyInstrument,
  isVocalPartInstrument,
  pitchLabel,
  proKeysSection,
} from "../core/types";
import { displayLyricLine, lyricLines, lyricLinesFromEvents } from "../core/lyrics";
import {
  buildRows,
  timelineHeight,
  TOP_BAND_H,
  WAVE_H,
  RULER_H,
  SECTION_H,
  PHRASE_H,
  LYRICS_H,
  PIANO_H,
  VOCAL_PIANO_TOP,
  VOCAL_PIANO_STEP,
  vocalPitchAtY,
  vocalPitchCenter,
  vocalPitchType,
  type RowInfo,
} from "./timelineLayout";

export interface ViewWindow {
  startTime: number;
  pxPerSecond: number;
}

export interface TimelineActions {
  seek(tick: number): void;
  beginEdit(): void;
  addNote(tick: number, type: number): string;
  deleteNotes(ids: string[]): void;
  moveNote(id: string, tick: number, type: number): void;
  resizeNote(id: string, length: number): void;
  select(ids: string[]): void;
  addPhrase(tick: number, length: number): string;
  resizePhrase(id: string, length: number): void;
  deletePhrase(id: string): void;
  normalize(): void;
}

export interface TimelineProps {
  chart: Chart;
  track: Track;
  instrument: InstrumentDef;
  timing: Timing;
  view: ViewWindow;
  onViewChange(view: ViewWindow): void;
  playheadTick: number;
  selection: string[];
  snap: number;
  engine: AudioEngine;
  audioVersion: number;
  follow: boolean;
  actions: TimelineActions;
  onWidthChange?(width: number): void;
}

type DragState =
  | { kind: "scrub" }
  | {
      kind: "move";
      origin: Map<string, { tick: number; type: number }>;
      grabTick: number;
      grabRow: number;
      grabPitch?: number;
      primaryId: string;
      snapshot: boolean;
      moved: boolean;
    }
  | { kind: "resize"; id: string; snapshot: boolean; moved: boolean }
  | { kind: "phrase"; id: string; startTick: number }
  | null;

const COLORS = {
  bg: "#0b0b11",
  rulerBg: "#101018",
  measure: "rgba(255,255,255,0.16)",
  beat: "rgba(255,255,255,0.07)",
  snap: "rgba(255,255,255,0.028)",
  laneLine: "#1b1b26",
  laneStripe: "rgba(255,255,255,0.017)",
  text: "#8e8ea6",
  textBright: "#d4d4e4",
  playhead: "#f5f3ff",
  sectionBg: "rgba(56,189,248,0.16)",
  sectionText: "#7dd3fc",
  phrase: "rgba(251,191,36,0.22)",
  phraseEdge: "rgba(251,191,36,0.5)",
  wave: "#a855f7",
};

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function lowerBound(notes: Note[], tick: number): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].tick < tick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function TimelineLabels({ instrument }: { instrument: InstrumentDef }) {
  const rows = buildRows(instrument);
  if (!instrument.hasNotes) {
    return (
      <div className="lane-gutter" aria-hidden="true">
        <div className="lane-gutter-top" style={{ height: TOP_BAND_H }}>
          <span className="gutter-track">{instrument.short}</span>
        </div>
        <div className="lane-label lane-label-lyrics" style={{ height: LYRICS_H }}>
          <span className="lane-dot" style={{ background: "#c084fc" }} />
          <span>Lyrics</span>
        </div>
        <div className="lane-label lane-label-piano" style={{ height: PIANO_H }}>
          <span className="lane-dot" style={{ background: "#c084fc" }} />
          <span>Piano</span>
        </div>
      </div>
    );
  }
  const proKeys = instrument.id === "proKeys";
  return (
    <div className="lane-gutter" aria-hidden="true">
      <div className="lane-gutter-top" style={{ height: TOP_BAND_H }}>
        <span className="gutter-track">{instrument.short}</span>
      </div>
      {rows.map((row) =>
        proKeys ? (
          <div
            key={`${row.type}-${row.label}`}
            className={`lane-label lane-key ${isBlackKey(row.type) ? "lane-key-black" : "lane-key-white"}`}
            style={{ height: row.height }}
            title={`${row.label} · ${proKeysSection(row.type).name}`}
          >
            {isBlackKey(row.type) ? (
              <span className="lane-key-cap" style={{ background: row.color }}>
                {row.label}
              </span>
            ) : (
              <span
                className="lane-key-white-body"
                style={{ background: row.color, boxShadow: "inset -1px 0 0 rgba(0,0,0,0.45)" }}
              >
                {row.label}
              </span>
            )}
          </div>
        ) : (
          <div
            key={`${row.type}-${row.label}`}
            className={`lane-label ${row.laneIndex == null ? "lane-label-open" : ""}`}
            style={{ height: row.height }}
          >
            <span className="lane-dot" style={{ background: row.color }} />
            <span>{row.label}</span>
          </div>
        ),
      )}
    </div>
  );
}

export function Timeline(props: TimelineProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const [size, setSize] = useState({ width: 800, height: 300 });
  const hoverRef = useRef<{ x: number; y: number } | null>(null);
  const dragRef = useRef<DragState>(null);
  const dirtyRef = useRef(true);
  const rowsRef = useRef<RowInfo[]>(buildRows(props.instrument));
  rowsRef.current = buildRows(props.instrument);

  const invalidate = () => {
    dirtyRef.current = true;
  };

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0].contentRect;
      setSize({
        width: Math.max(200, Math.round(rect.width)),
        height: timelineHeight(propsRef.current.instrument),
      });
      propsRef.current.onWidthChange?.(Math.max(200, Math.round(rect.width)));
      invalidate();
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    invalidate();
  });

  useEffect(() => {
    setSize((prev) => ({ ...prev, height: timelineHeight(propsRef.current.instrument) }));
    invalidate();
  }, [props.instrument]);

  useEffect(() => {
    let frame = 0;
    let mounted = true;

    const render = () => {
      if (!mounted) return;
      const canvas = canvasRef.current;
      const p = propsRef.current;
      const playing = p.engine.playing;
      if (canvas && (dirtyRef.current || playing)) {
        dirtyRef.current = false;
        drawTimeline(canvas, p, hoverRef.current, size.width, onFollow);
      }
      frame = requestAnimationFrame(render);
    };

    const onFollow = (startTime: number, pxPerSecond: number) => {
      const p = propsRef.current;
      if (!p.follow || !p.engine.playing) return;
      p.onViewChange({ startTime: Math.max(0, startTime), pxPerSecond });
    };

    frame = requestAnimationFrame(render);
    return () => {
      mounted = false;
      cancelAnimationFrame(frame);
    };
  }, [size.width]);

  const geometry = () => {
    const p = propsRef.current;
    return { rows: buildRows(p.instrument) };
  };

  const pointFromEvent = (event: PointerEvent | React.PointerEvent | React.MouseEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const xToTick = (x: number) => {
    const p = propsRef.current;
    return p.timing.tickAtSeconds(p.view.startTime + x / p.view.pxPerSecond);
  };

  const snappedTickAt = (x: number) => {
    const p = propsRef.current;
    return Math.max(0, snapTick(xToTick(x), p.chart.resolution, p.snap));
  };

  const rowAtY = (y: number): RowInfo | null => {
    const { rows } = geometry();
    return rows.find((row) => y >= row.top && y < row.top + row.height) ?? null;
  };

  const rowIndexAtY = (y: number): number | null => {
    const { rows } = geometry();
    const index = rows.findIndex((row) => y >= row.top && y < row.top + row.height);
    return index >= 0 ? index : null;
  };

  const timeToX = (p: TimelineProps, seconds: number) =>
    (seconds - p.view.startTime) * p.view.pxPerSecond;

  const hitTest = (x: number, y: number) => {
    const p = propsRef.current;
    if (!p.instrument.hasNotes) {
      const pitch = vocalPitchAtY(y);
      if (pitch == null) return null;
      const notes = p.track.notes;
      const startTick = p.timing.tickAtSeconds(p.view.startTime) - 1;
      const endTick = p.timing.tickAtSeconds(
        p.view.startTime + (canvasRef.current?.clientWidth ?? 800) / p.view.pxPerSecond,
      ) + 1;
      const reach = Math.max(5, VOCAL_PIANO_STEP * 0.85);
      for (let i = lowerBound(notes, endTick) - 1; i >= 0; i--) {
        const note = notes[i];
        if (!note) break;
        if (note.tick < startTick - 4) break;
        const notePitch = VOCAL_MIN_PITCH + Math.round(note.type);
        if (notePitch < VOCAL_MIN_PITCH || notePitch > VOCAL_MAX_PITCH) continue;
        if (Math.abs(vocalPitchCenter(notePitch) - y) > reach) continue;
        const x1 = timeToX(p, p.timing.secondsAtTick(note.tick));
        const x2 =
          note.length > 0
            ? timeToX(p, p.timing.secondsAtTick(note.tick + note.length))
            : x1 + 7;
        if (x >= x1 - 3 && x <= x2 + 3) {
          const resizeZone = note.length > 0 ? x > x2 - 7 : x > x1 + 4;
          return { note, resizeZone };
        }
      }
      return null;
    }
    const row = rowAtY(y);
    if (!row) return null;
    const notes = p.track.notes;
    const startTick = p.timing.tickAtSeconds(p.view.startTime) - 1;
    const endTick = p.timing.tickAtSeconds(
      p.view.startTime + (canvasRef.current?.clientWidth ?? 800) / p.view.pxPerSecond,
    ) + 1;
    for (let i = lowerBound(notes, endTick) - 1; i >= 0; i--) {
      const note = notes[i];
      if (!note) break;
      if (note.tick < startTick - 4) break;
      if (note.type !== row.type) continue;
      const x1 = timeToX(p, p.timing.secondsAtTick(note.tick));
      const x2 =
        note.length > 0
          ? timeToX(p, p.timing.secondsAtTick(note.tick + note.length))
          : x1 + 7;
      if (x >= x1 - 3 && x <= x2 + 3) {
        const resizeZone = note.length > 0 ? x > x2 - 7 : x > x1 + 4;
        return { note, resizeZone };
      }
    }
    return null;
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    const p = propsRef.current;
    const { x, y } = pointFromEvent(event);
    canvasRef.current?.setPointerCapture(event.pointerId);

    if (y < TOP_BAND_H) {
      if (y >= TOP_BAND_H - PHRASE_H) {
        const existingId = phraseAt(p, x, y);
        const existing = existingId
          ? p.track.phrases.find((candidate) => candidate.id === existingId)
          : undefined;
        p.actions.beginEdit();
        if (existing) {
          dragRef.current = {
            kind: "phrase",
            id: existing.id,
            startTick: existing.tick,
          };
        } else {
          const tick = snappedTickAt(x);
          const id = p.actions.addPhrase(tick, 0);
          dragRef.current = { kind: "phrase", id, startTick: tick };
        }
        invalidate();
        return;
      }
      dragRef.current = { kind: "scrub" };
      p.actions.seek(Math.max(0, xToTick(x)));
      invalidate();
      return;
    }

    const vocal = !p.instrument.hasNotes;
    const pitch = vocal ? vocalPitchAtY(y) : null;
    if (vocal && pitch == null) {
      dragRef.current = { kind: "scrub" };
      p.actions.seek(Math.max(0, xToTick(x)));
      invalidate();
      return;
    }

    const hit = hitTest(x, y);
    if (hit) {
      if (event.shiftKey) {
        const next = p.selection.includes(hit.note.id)
          ? p.selection.filter((id) => id !== hit.note.id)
          : [...p.selection, hit.note.id];
        p.actions.select(next);
        dragRef.current = null;
        invalidate();
        return;
      }
      const selection = p.selection.includes(hit.note.id) ? p.selection : [hit.note.id];
      if (!p.selection.includes(hit.note.id)) p.actions.select(selection);

      if (hit.resizeZone) {
        p.actions.beginEdit();
        dragRef.current = { kind: "resize", id: hit.note.id, snapshot: true, moved: false };
      } else {
        const origin = new Map<string, { tick: number; type: number }>();
        for (const id of selection) {
          const note = p.track.notes.find((candidate) => candidate.id === id);
          if (note) origin.set(id, { tick: note.tick, type: note.type });
        }
        dragRef.current = {
          kind: "move",
          origin,
          grabTick: snappedTickAt(x),
          grabRow: rowIndexAtY(y) ?? 0,
          grabPitch: pitch ?? undefined,
          primaryId: hit.note.id,
          snapshot: false,
          moved: false,
        };
      }
      invalidate();
      return;
    }

    let type: number;
    let grabRow: number;
    if (vocal) {
      type = vocalPitchType(pitch as number);
      grabRow = 0;
    } else {
      const row = rowAtY(y);
      if (!row) return;
      type = row.type;
      grabRow = rowIndexAtY(y) ?? 0;
    }
    const tick = findPlacementTick(xToTick(x), p.chart.resolution, p.snap, p.track.notes, type);
    if (tick == null) return;
    p.actions.beginEdit();
    const id = p.actions.addNote(tick, type);
    p.actions.select([id]);
    dragRef.current = {
      kind: "move",
      origin: new Map([[id, { tick, type }]]),
      grabTick: tick,
      grabRow,
      grabPitch: pitch ?? undefined,
      primaryId: id,
      snapshot: true,
      moved: false,
    };
    invalidate();
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const p = propsRef.current;
    const { x, y } = pointFromEvent(event);
    hoverRef.current = { x, y };
    invalidate();

    const drag = dragRef.current;
    if (!drag) {
      const hit = hitTest(x, y);
      const row = rowAtY(y);
      const piano = !p.instrument.hasNotes && vocalPitchAtY(y) != null;
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.style.cursor = hit
          ? hit.resizeZone
            ? "ew-resize"
            : "grab"
          : row || piano
            ? "crosshair"
            : "default";
      }
      return;
    }

    if (drag.kind === "scrub") {
      p.actions.seek(Math.max(0, xToTick(x)));
      invalidate();
      return;
    }

    if (drag.kind === "resize") {
      const note = p.track.notes.find((candidate) => candidate.id === drag.id);
      if (!note) return;
      const target = Math.max(0, snappedTickAt(x));
      p.actions.resizeNote(drag.id, Math.max(0, target - note.tick));
      drag.moved = true;
      invalidate();
      return;
    }

    if (drag.kind === "phrase") {
      const target = Math.max(0, snappedTickAt(x));
      p.actions.resizePhrase(drag.id, Math.max(0, target - drag.startTick));
      invalidate();
      return;
    }

    if (drag.kind === "move") {
      const rows = rowsRef.current;
      const vocal = !p.instrument.hasNotes;
      const targetTick = snappedTickAt(x);
      const deltaTick = targetTick - drag.grabTick;
      const pitch = vocal ? vocalPitchAtY(y) : null;
      const rowIndex = vocal ? null : rowIndexAtY(y);
      const deltaRow = rowIndex == null ? 0 : rowIndex - drag.grabRow;
      const deltaPitch =
        vocal && pitch != null && drag.grabPitch != null ? pitch - drag.grabPitch : 0;
      if (!drag.snapshot) {
        p.actions.beginEdit();
        drag.snapshot = true;
      }
      for (const [id, origin] of drag.origin) {
        if (vocal) {
          const nextType = Math.min(
            VOCAL_MAX_PITCH - VOCAL_MIN_PITCH,
            Math.max(0, origin.type + deltaPitch),
          );
          p.actions.moveNote(id, Math.max(0, origin.tick + deltaTick), nextType);
        } else {
          const originRow = rows.findIndex((row) => row.type === origin.type);
          const nextRow = Math.min(rows.length - 1, Math.max(0, originRow + deltaRow));
          p.actions.moveNote(id, Math.max(0, origin.tick + deltaTick), rows[nextRow].type);
        }
      }
      drag.moved = true;
      invalidate();
    }
  };

  const endDrag = () => {
    const p = propsRef.current;
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (drag.kind === "phrase") {
      const phrase = p.track.phrases.find((candidate) => candidate.id === drag.id);
      if (phrase && phrase.length <= 0) {
        p.actions.resizePhrase(drag.id, p.timing.ticksPerMeasure(phrase.tick));
      }
    }
    if ((drag.kind === "move" || drag.kind === "resize") && drag.moved) {
      p.actions.normalize();
    }
    invalidate();
  };

  const onContextMenu = (event: React.MouseEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    const p = propsRef.current;
    const { x, y } = pointFromEvent(event);
    const hit = hitTest(x, y);
    if (hit) {
      p.actions.beginEdit();
      p.actions.deleteNotes([hit.note.id]);
      p.actions.normalize();
      invalidate();
      return;
    }
    const phrase = phraseAt(p, x, y);
    if (phrase) {
      p.actions.beginEdit();
      p.actions.deletePhrase(phrase);
      invalidate();
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const p = propsRef.current;
      if (event.ctrlKey || event.metaKey) {
        const rect = canvas.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const anchor = p.view.startTime + x / p.view.pxPerSecond;
        const factor = Math.exp(-event.deltaY * 0.0016);
        const pxPerSecond = Math.min(2400, Math.max(40, p.view.pxPerSecond * factor));
        p.onViewChange({
          startTime: Math.max(0, anchor - x / pxPerSecond),
          pxPerSecond,
        });
      } else {
        const delta = (event.deltaY + event.deltaX) / p.view.pxPerSecond;
        p.onViewChange({
          startTime: Math.max(0, p.view.startTime + delta * 0.9),
          pxPerSecond: p.view.pxPerSecond,
        });
      }
      invalidate();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <div className="timeline-shell">
      <TimelineLabels instrument={props.instrument} />
      <div className="canvas-wrap" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          className="timeline-canvas"
          width={size.width}
          height={size.height}
          style={{ width: "100%", height: size.height }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerLeave={() => {
            hoverRef.current = null;
            invalidate();
          }}
          onContextMenu={onContextMenu}
          onDoubleClick={(event) => {
            const p = propsRef.current;
            const { x } = pointFromEvent(event);
            p.actions.seek(snappedTickAt(x));
          }}
        />
      </div>
    </div>
  );
}

function phraseAt(p: TimelineProps, x: number, y: number): string | null {
  if (y < TOP_BAND_H - PHRASE_H || y >= TOP_BAND_H) return null;
  const seconds = p.view.startTime + x / p.view.pxPerSecond;
  for (const phrase of p.track.phrases) {
    if (phrase.kind !== "starpower") continue;
    const start = p.timing.secondsAtTick(phrase.tick);
    const end = p.timing.secondsAtTick(phrase.tick + phrase.length);
    if (seconds >= start && seconds < end) return phrase.id;
  }
  return null;
}


function drawTimeline(
  canvas: HTMLCanvasElement,
  p: TimelineProps,
  hover: { x: number; y: number } | null,
  width: number,
  onFollow: (startTime: number, pxPerSecond: number) => void,
) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const height = timelineHeight(p.instrument);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);

  const rows = buildRows(p.instrument);
  const { timing, view } = p;
  const startTime = view.startTime;
  const pxPerSecond = view.pxPerSecond;
  const endTime = startTime + width / pxPerSecond;
  const timeToX = (seconds: number) => (seconds - startTime) * pxPerSecond;
  const startTick = timing.tickAtSeconds(startTime);
  const endTick = timing.tickAtSeconds(endTime);
  const playheadSeconds = p.engine.playing
    ? p.engine.position - p.chart.meta.offset
    : timing.secondsAtTick(p.playheadTick);
  const playheadX = timeToX(playheadSeconds);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, TOP_BAND_H, width, height - TOP_BAND_H);
  ctx.clip();
  const proKeys = p.instrument.id === "proKeys";
  for (const row of rows) {
    ctx.fillStyle = proKeys
      ? hexToRgba(row.color, isBlackKey(row.type) ? 0.07 : 0.11)
      : rows.indexOf(row) % 2 === 0
        ? COLORS.laneStripe
        : "transparent";
    ctx.fillRect(0, row.top, width, row.height);
    ctx.strokeStyle = COLORS.laneLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, row.top + row.height - 0.5);
    ctx.lineTo(width, row.top + row.height - 0.5);
    ctx.stroke();
  }
  ctx.restore();

  const secondsPerTick = (60 / timing.bpmAtTick(Math.max(0, startTick)) / timing.resolution) || 0.001;
  const drawGridLine = (x: number, color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, 0);
    ctx.lineTo(Math.round(x) + 0.5, height);
    ctx.stroke();
  };

  const snapStep = Math.max(1, Math.round((timing.resolution * 4) / p.snap));
  const snapPx = snapStep * secondsPerTick * pxPerSecond;
  if (snapPx > 5) {
    const first = Math.floor(startTick / snapStep) * snapStep;
    for (let tick = first; tick <= endTick; tick += snapStep) {
      if (tick < 0) continue;
      drawGridLine(timeToX(timing.secondsAtTick(tick)), COLORS.snap);
    }
  }

  const beatStep = timing.resolution;
  if (beatStep * secondsPerTick * pxPerSecond > 6) {
    const first = Math.floor(startTick / beatStep) * beatStep;
    for (let tick = first; tick <= endTick; tick += beatStep) {
      if (tick < 0) continue;
      drawGridLine(timeToX(timing.secondsAtTick(tick)), COLORS.beat);
    }
  }

  const measures = timing.measures(Math.max(0, startTick - 8), endTick + 8);
  const measureSpacing = measures.length > 1
    ? timeToX(timing.secondsAtTick(measures[1].tick)) - timeToX(timing.secondsAtTick(measures[0].tick))
    : 0;
  const measureEvery = measureSpacing > 46 ? 1 : measureSpacing > 22 ? 4 : 8;
  for (const measure of measures) {
    const x = timeToX(timing.secondsAtTick(measure.tick));
    if (x < -2 || x > width + 2) continue;
    drawGridLine(x, COLORS.measure);
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, WAVE_H);
  ctx.clip();
  const midY = WAVE_H / 2;
  const peaks = p.engine.peaks;
  if (peaks.length && p.engine.buffer) {
    const sampleRate = p.engine.buffer.sampleRate;
    const audioStart = startTime + p.chart.meta.offset;
    const audioEnd = endTime + p.chart.meta.offset;
    const samplesPerPixel = ((audioEnd - audioStart) * sampleRate) / width;
    const level = pickPeakLevel(peaks, Math.max(1, samplesPerPixel));
    if (level) {
      ctx.fillStyle = "rgba(168,85,247,0.42)";
      ctx.beginPath();
      const startBucket = Math.floor((audioStart * sampleRate) / level.bucket);
      const endBucket = Math.ceil((audioEnd * sampleRate) / level.bucket);
      for (let bucket = startBucket; bucket <= endBucket; bucket++) {
        if (bucket < 0 || bucket >= level.max.length) continue;
        const x = ((bucket * level.bucket) / sampleRate - (startTime + p.chart.meta.offset)) * pxPerSecond;
        const yTop = midY - level.max[bucket] * (midY - 6);
        const yBottom = midY - level.min[bucket] * (midY - 6);
        ctx.rect(x, yTop, Math.max(1, pxPerSecond * (level.bucket / sampleRate)), Math.max(1, yBottom - yTop));
      }
      ctx.fill();
    }
  } else {
    ctx.fillStyle = "rgba(255,255,255,0.05)";
    ctx.fillRect(width / 2 - 120, midY - 1, 240, 2);
    ctx.fillStyle = COLORS.text;
    ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("No audio loaded — import an audio file to see the waveform", width / 2, midY + 22);
    ctx.textAlign = "left";
  }
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.beginPath();
  ctx.moveTo(0, midY + 0.5);
  ctx.lineTo(width, midY + 0.5);
  ctx.stroke();
  ctx.restore();

  const tempoTick = Math.max(
    0,
    p.engine.playing ? timing.tickAtSeconds(playheadSeconds) : p.playheadTick,
  );
  const activeTempo = `${formatBpm(timing.bpmAtTick(tempoTick))} BPM`;
  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
  const tempoBadgeWidth = ctx.measureText(activeTempo).width + 10;
  ctx.fillStyle = "rgba(11,11,17,0.75)";
  roundRect(ctx, 4, 4, tempoBadgeWidth, 16, 3);
  ctx.fill();
  ctx.strokeStyle = "rgba(168,85,247,0.5)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = "#d8b4fe";
  ctx.fillText(activeTempo, 9, 16);

  let lastTempoLabel = 4 + tempoBadgeWidth;
  for (let index = 1; index < timing.bpms.length; index++) {
    const point = timing.bpms[index];
    const previous = timing.bpms[index - 1];
    if (point.bpm === previous.bpm) continue;
    const x = timeToX(timing.secondsAtTick(point.tick));
    if (x < 4 || x > width - 4) continue;
    const label = `${formatBpm(previous.bpm)} → ${formatBpm(point.bpm)} BPM`;
    const labelWidth = ctx.measureText(label).width + 8;
    if (x < lastTempoLabel + 4) continue;
    lastTempoLabel = x + labelWidth;
    ctx.strokeStyle = "rgba(251,191,36,0.55)";
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, 0);
    ctx.lineTo(Math.round(x) + 0.5, WAVE_H);
    ctx.stroke();
    ctx.fillStyle = "#fbbf24";
    ctx.beginPath();
    ctx.moveTo(x - 3, 0);
    ctx.lineTo(x + 3, 0);
    ctx.lineTo(x, 5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(11,11,17,0.8)";
    roundRect(ctx, x, 4, labelWidth, 16, 3);
    ctx.fill();
    ctx.strokeStyle = "rgba(251,191,36,0.4)";
    ctx.stroke();
    ctx.fillStyle = "#fbbf24";
    ctx.fillText(label, x + 4, 16);
  }

  ctx.fillStyle = COLORS.rulerBg;
  ctx.fillRect(0, WAVE_H, width, RULER_H);
  ctx.strokeStyle = "#1e1e2a";
  ctx.beginPath();
  ctx.moveTo(0, WAVE_H + 0.5);
  ctx.lineTo(width, WAVE_H + 0.5);
  ctx.moveTo(0, WAVE_H + RULER_H - 0.5);
  ctx.lineTo(width, WAVE_H + RULER_H - 0.5);
  ctx.stroke();

  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = COLORS.text;
  let lastLabelX = -1000;
  measures.forEach((measure, index) => {
    if (index % measureEvery !== 0) return;
    const x = timeToX(timing.secondsAtTick(measure.tick));
    if (x < 4 || x > width - 4) return;
    if (x - lastLabelX < 34) return;
    lastLabelX = x;
    ctx.fillText(String(measure.number), x + 3, WAVE_H + 16);
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, WAVE_H + RULER_H - 6);
    ctx.lineTo(Math.round(x) + 0.5, WAVE_H + RULER_H - 1);
    ctx.stroke();
  });

  const sectionY = WAVE_H + RULER_H;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, sectionY, width, SECTION_H);
  ctx.clip();
  ctx.font = "10px ui-sans-serif, system-ui, sans-serif";
  let lastSectionRight = -100;
  const sections = p.chart.events
    .filter((event) => /^section\s+/i.test(event.text))
    .sort((a, b) => a.tick - b.tick);
  for (const section of sections) {
    const x = timeToX(timing.secondsAtTick(section.tick));
    if (x < -200 || x > width) continue;
    const label = section.text.replace(/^section\s+/i, "");
    const textWidth = ctx.measureText(label).width;
    const chipWidth = textWidth + 12;
    if (x < lastSectionRight) continue;
    lastSectionRight = x + chipWidth;
    ctx.fillStyle = COLORS.sectionBg;
    roundRect(ctx, x, sectionY + 2, chipWidth, SECTION_H - 5, 3);
    ctx.fill();
    ctx.fillStyle = COLORS.sectionText;
    ctx.fillText(label, x + 6, sectionY + 13);
    ctx.strokeStyle = "rgba(56,189,248,0.22)";
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, sectionY);
    ctx.lineTo(Math.round(x) + 0.5, height);
    ctx.stroke();
  }
  ctx.restore();

  const phraseY = sectionY + SECTION_H;
  ctx.fillStyle = "rgba(255,255,255,0.02)";
  ctx.fillRect(0, phraseY, width, PHRASE_H);
  for (const phrase of p.track.phrases) {
    if (phrase.kind !== "starpower") continue;
    const x1 = timeToX(timing.secondsAtTick(phrase.tick));
    const x2 = timeToX(timing.secondsAtTick(phrase.tick + phrase.length));
    if (x2 < 0 || x1 > width) continue;
    ctx.fillStyle = COLORS.phrase;
    roundRect(ctx, x1, phraseY + 2, Math.max(3, x2 - x1), PHRASE_H - 4, 3);
    ctx.fill();
    ctx.strokeStyle = COLORS.phraseEdge;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, TOP_BAND_H, width, height - TOP_BAND_H);
  ctx.clip();
  const visibleStartTick = Math.max(0, startTick - 8);
  const startIndex = lowerBound(p.track.notes, visibleStartTick);
  const selected = new Set(p.selection);
  for (let i = startIndex; i < p.track.notes.length; i++) {
    const note = p.track.notes[i];
    if (note.tick > endTick + 8) break;
    const row = rows.find((candidate) => candidate.type === note.type);
    if (!row) continue;
    const x1 = timeToX(timing.secondsAtTick(note.tick));
    const x2 = note.length > 0 ? timeToX(timing.secondsAtTick(note.tick + note.length)) : x1;
    const noteWidth = Math.max(7, x2 - x1);
    if (x1 > width + 4 || x1 + noteWidth < -4) continue;
    const isSelected = selected.has(note.id);

    if (note.length > 0) {
      ctx.fillStyle = hexToRgba(row.color, 0.4);
      roundRect(ctx, x1 + 6, row.top + row.height / 2 - 4, Math.max(2, noteWidth - 6), 8, 4);
      ctx.fill();
    }

    const headHeight = row.height - 9;
    ctx.globalAlpha = note.dynamic === "ghost" ? 0.45 : 1;
    ctx.fillStyle = row.color;
    roundRect(ctx, x1, row.top + 4, 9, headHeight, 3);
    ctx.fill();
    ctx.globalAlpha = 1;

    if (note.dynamic === "accent") {
      ctx.strokeStyle = "rgba(255,255,255,0.85)";
      ctx.lineWidth = 1.5;
      roundRect(ctx, x1 + 0.5, row.top + 4.5, 8, headHeight - 1, 3);
      ctx.stroke();
    }

    if (note.cymbal) {
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      ctx.beginPath();
      ctx.arc(x1 + 4.5, row.top + row.height / 2, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    if (note.force === "hopo") {
      ctx.fillStyle = "rgba(255,255,255,0.75)";
      ctx.beginPath();
      ctx.arc(x1 + 4.5, row.top + row.height / 2, 1.6, 0, Math.PI * 2);
      ctx.fill();
    } else if (note.force === "tap") {
      ctx.strokeStyle = "rgba(255,255,255,0.8)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x1 + 2, row.top + 6);
      ctx.lineTo(x1 + 7, row.top + 6);
      ctx.stroke();
    }

    if (isSelected) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      roundRect(ctx, x1 - 1, row.top + 3, Math.max(11, noteWidth + 1), row.height - 7, 4);
      ctx.stroke();
    }
  }
  ctx.restore();

  if (!p.instrument.hasNotes) {
    drawLyricsBand(ctx, p, width, timing, timeToX, playheadSeconds);
    drawVocalPiano(ctx, p, width, timing, timeToX, startTick, endTick);
  }

  if (hover && !p.engine.playing) {
    if (!p.instrument.hasNotes) {
      const pitch = vocalPitchAtY(hover.y);
      if (pitch != null) {
        const tick = snapTick(Math.max(0, timing.tickAtSeconds(startTime + hover.x / pxPerSecond)), timing.resolution, p.snap);
        const type = vocalPitchType(pitch);
        const exists = p.track.notes.some((note) => note.tick === tick && note.type === type);
        if (!exists) {
          const x = timeToX(timing.secondsAtTick(tick));
          const cy = vocalPitchCenter(pitch);
          ctx.fillStyle = hexToRgba("#c084fc", 0.32);
          roundRect(ctx, x, cy - 2.5, 7, 5, 2.5);
          ctx.fill();
          ctx.strokeStyle = "rgba(255,255,255,0.22)";
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    } else {
      const row = rows.find((candidate) => hover.y >= candidate.top && hover.y < candidate.top + candidate.height);
      if (row) {
        const tick = snapTick(Math.max(0, timing.tickAtSeconds(startTime + hover.x / pxPerSecond)), timing.resolution, p.snap);
        const exists = p.track.notes.some((note) => note.tick === tick && note.type === row.type);
        if (!exists) {
          const x = timeToX(timing.secondsAtTick(tick));
          ctx.fillStyle = hexToRgba(row.color, 0.32);
          roundRect(ctx, x, row.top + 4, 9, row.height - 9, 3);
          ctx.fill();
          ctx.strokeStyle = "rgba(255,255,255,0.22)";
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }
  }

  if (playheadX >= -1 && playheadX <= width + 1) {
    const x = Math.round(playheadX) + 0.5;
    ctx.strokeStyle = COLORS.playhead;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
    ctx.fillStyle = COLORS.playhead;
    ctx.beginPath();
    ctx.moveTo(x - 5, WAVE_H + 1);
    ctx.lineTo(x + 5, WAVE_H + 1);
    ctx.lineTo(x, WAVE_H + 8);
    ctx.closePath();
    ctx.fill();
  }

  if (p.engine.playing && p.follow && playheadX > width * 0.85) {
    onFollow(playheadSeconds - (width * 0.25) / pxPerSecond, pxPerSecond);
  }
}

function hexToRgba(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function drawLyricsBand(
  ctx: CanvasRenderingContext2D,
  p: TimelineProps,
  width: number,
  timing: Timing,
  timeToX: (seconds: number) => number,
  playheadSeconds: number,
) {
  const top = TOP_BAND_H;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, top, width, LYRICS_H);
  ctx.clip();

  ctx.fillStyle = "rgba(255,255,255,0.012)";
  ctx.fillRect(0, top, width, LYRICS_H);

  const lines = isHarmonyInstrument(p.instrument.id)
    ? lyricLinesFromEvents(p.track.events)
    : lyricLines(p.chart);
  const rowHeight = 24;
  const rowRight: number[] = [];
  const playheadTick = p.engine.playing
    ? timing.tickAtSeconds(playheadSeconds)
    : p.playheadTick;

  ctx.font = "12px ui-sans-serif, system-ui, sans-serif";
  ctx.textBaseline = "middle";

  for (const line of lines) {
    const x = timeToX(timing.secondsAtTick(line.startTick));
    const x2 = timeToX(timing.secondsAtTick(line.endTick));
    if (x2 < -80 || x > width + 80) continue;

    let row = rowRight.findIndex((right) => right < x - 12);
    if (row < 0) {
      row = rowRight.length;
      rowRight.push(0);
    }
    rowRight[row] = Math.max(rowRight[row], x2);

    const y = top + 10 + row * rowHeight;
    if (y + rowHeight > top + LYRICS_H - 6) continue;

    const active = playheadTick >= line.startTick && playheadTick < line.endTick;
    const boxWidth = Math.max(46, (x2 > x ? x2 : x + 46) - x);
    ctx.fillStyle = active ? "rgba(168,85,247,0.22)" : "rgba(255,255,255,0.045)";
    roundRect(ctx, x, y, boxWidth, rowHeight - 6, 4);
    ctx.fill();
    if (active) {
      ctx.strokeStyle = "rgba(192,132,252,0.65)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.fillStyle = active ? "#f6f2ff" : "#b9b9cf";
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 6, y, Math.max(24, boxWidth - 10), rowHeight - 6);
    ctx.clip();
    ctx.fillText(displayLyricLine(line), x + 7, y + (rowHeight - 6) / 2);
    ctx.restore();

    ctx.fillStyle = "rgba(192,132,252,0.35)";
    for (const word of line.words) {
      ctx.fillRect(timeToX(timing.secondsAtTick(word.tick)), y + rowHeight - 9, 1, 4);
    }
  }

  if (!lines.length) {
    ctx.fillStyle = COLORS.text;
    ctx.textAlign = "center";
    ctx.fillText(
      p.instrument.id === "vocals"
        ? "No lyrics yet — import a .mid, .chart or TTML file, or add a line in the Lyrics tab"
        : "No lyrics on this harmony part yet — auto-chart a score or MIDI with backing vocals",
      width / 2,
      top + 44,
    );
    ctx.textAlign = "left";
  }

  ctx.restore();
  ctx.textBaseline = "alphabetic";
}

function drawVocalPiano(
  ctx: CanvasRenderingContext2D,
  p: TimelineProps,
  width: number,
  timing: Timing,
  timeToX: (seconds: number) => number,
  startTick: number,
  endTick: number,
) {
  if (!isVocalPartInstrument(p.instrument.id)) return;
  const top = VOCAL_PIANO_TOP;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, top, width, PIANO_H);
  ctx.clip();

  ctx.fillStyle = "rgba(192,132,252,0.03)";
  ctx.fillRect(0, top, width, PIANO_H);

  for (let pitch = VOCAL_MIN_PITCH; pitch <= VOCAL_MAX_PITCH; pitch++) {
    const bandTop = vocalPitchCenter(pitch) - VOCAL_PIANO_STEP / 2;
    if (isBlackKey(pitch)) {
      ctx.fillStyle = "rgba(0,0,0,0.3)";
      ctx.fillRect(0, bandTop, width, VOCAL_PIANO_STEP);
    }
    if (pitch % 12 === 0) {
      ctx.strokeStyle = "rgba(255,255,255,0.1)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(bandTop) + 0.5);
      ctx.lineTo(width, Math.round(bandTop) + 0.5);
      ctx.stroke();
    }
  }
  ctx.strokeStyle = COLORS.laneLine;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, top + 0.5);
  ctx.lineTo(width, top + 0.5);
  ctx.moveTo(0, top + PIANO_H - 0.5);
  ctx.lineTo(width, top + PIANO_H - 0.5);
  ctx.stroke();

  ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = "rgba(192,132,252,0.6)";
  ctx.textBaseline = "middle";
  for (let pitch = VOCAL_MIN_PITCH; pitch <= VOCAL_MAX_PITCH; pitch++) {
    if (pitch % 12 !== 0) continue;
    ctx.fillText(pitchLabel(pitch), 6, vocalPitchCenter(pitch));
  }
  ctx.textBaseline = "alphabetic";

  const selected = new Set(p.selection);
  const startIndex = lowerBound(p.track.notes, Math.max(0, startTick - 8));
  for (let i = startIndex; i < p.track.notes.length; i++) {
    const note = p.track.notes[i];
    if (note.tick > endTick + 8) break;
    const pitch = VOCAL_MIN_PITCH + Math.round(note.type);
    if (pitch < VOCAL_MIN_PITCH || pitch > VOCAL_MAX_PITCH) continue;
    const x1 = timeToX(timing.secondsAtTick(note.tick));
    const x2 =
      note.length > 0 ? timeToX(timing.secondsAtTick(note.tick + note.length)) : x1;
    const noteWidth = Math.max(7, x2 - x1);
    if (x1 > width + 4 || x1 + noteWidth < -4) continue;
    const cy = vocalPitchCenter(pitch);
    const noteHeight = 5;
    let slideFrom: number | null = null;
    if (note.slide) {
      for (let j = i - 1; j >= 0; j--) {
        const previous = p.track.notes[j];
        if (previous.tick >= note.tick) continue;
        const previousPitch = VOCAL_MIN_PITCH + Math.round(previous.type);
        if (previousPitch >= VOCAL_MIN_PITCH && previousPitch <= VOCAL_MAX_PITCH) {
          slideFrom = vocalPitchCenter(previousPitch);
        }
        break;
      }
    }
    if (slideFrom != null) {
      const ramp = Math.min(noteWidth, 22);
      ctx.fillStyle = "#d8b4fe";
      ctx.beginPath();
      ctx.moveTo(x1, slideFrom - noteHeight / 2);
      ctx.lineTo(x1 + ramp, cy - noteHeight / 2);
      ctx.lineTo(x1 + noteWidth, cy - noteHeight / 2);
      ctx.lineTo(x1 + noteWidth, cy + noteHeight / 2);
      ctx.lineTo(x1 + ramp, cy + noteHeight / 2);
      ctx.lineTo(x1, slideFrom + noteHeight / 2);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "rgba(216,180,254,0.95)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x1, slideFrom);
      ctx.lineTo(x1 + ramp, cy);
      ctx.stroke();
    } else {
      ctx.fillStyle = "#c084fc";
      roundRect(ctx, x1, cy - noteHeight / 2, noteWidth, noteHeight, 2.5);
      ctx.fill();
    }
    if (selected.has(note.id)) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      const outlineTop = Math.min(cy, slideFrom ?? cy) - noteHeight / 2 - 1;
      const outlineBottom = Math.max(cy, slideFrom ?? cy) + noteHeight / 2 + 1;
      roundRect(ctx, x1 - 1, outlineTop, noteWidth + 2, outlineBottom - outlineTop, 3);
      ctx.stroke();
    }
  }
  ctx.restore();
}
