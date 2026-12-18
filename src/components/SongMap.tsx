import { useEffect, useRef, useState } from "react";
import type { AudioEngine } from "../audio/engine";
import type { Timing } from "../core/timing";
import type { Chart, InstrumentDef, Track } from "../core/types";
import { isHarmonyInstrument } from "../core/types";
import { lyricLines, lyricLinesFromEvents } from "../core/lyrics";
import { buildRows } from "./timelineLayout";
import type { ViewWindow } from "./Timeline";

const HEIGHT = 96;

export function SongMap({
  chart,
  track,
  instrument,
  timing,
  playheadTick,
  view,
  engine,
  onSeek,
}: {
  chart: Chart;
  track: Track;
  instrument: InstrumentDef;
  timing: Timing;
  playheadTick: number;
  view: ViewWindow;
  engine: AudioEngine;
  onSeek(tick: number): void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(600);
  const draggingRef = useRef(false);
  const propsRef = useRef({ chart, track, instrument, timing, playheadTick, view, engine, onSeek });
  propsRef.current = { chart, track, instrument, timing, playheadTick, view, engine, onSeek };

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const observer = new ResizeObserver((entries) => {
      setWidth(Math.max(200, Math.round(entries[0].contentRect.width)));
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let frame = 0;
    const render = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const p = propsRef.current;
        drawSongMap(canvas, p.chart, p.track, p.instrument, p.timing, p.view, p.playheadTick, p.engine, width);
      }
      frame = requestAnimationFrame(render);
    };
    frame = requestAnimationFrame(render);
    return () => cancelAnimationFrame(frame);
  }, [width]);

  const seekFromEvent = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const p = propsRef.current;
    const duration = songDuration(p.chart, p.timing, p.engine);
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    p.onSeek(p.timing.tickAtSeconds(ratio * duration));
  };

  return (
    <div className="songmap">
      <div className="songmap-head">
        <span>OVERVIEW</span>
        <span className="muted">click to jump</span>
      </div>
      <div className="songmap-canvas" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          width={width}
          height={HEIGHT}
          style={{ width: "100%", height: HEIGHT }}
          onPointerDown={(event) => {
            draggingRef.current = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            seekFromEvent(event);
          }}
          onPointerMove={(event) => {
            if (draggingRef.current) seekFromEvent(event);
          }}
          onPointerUp={() => {
            draggingRef.current = false;
          }}
        />
      </div>
    </div>
  );
}

export function songDuration(chart: Chart, timing: Timing, engine: AudioEngine): number {
  let lastTick = 0;
  for (const track of chart.tracks) {
    const last = track.notes[track.notes.length - 1];
    if (last) lastTick = Math.max(lastTick, last.tick + last.length);
  }
  const fromChart = timing.secondsAtTick(lastTick) + 4;
  const fromAudio = engine.buffer ? engine.duration - chart.meta.offset : 0;
  return Math.max(30, fromChart, fromAudio);
}

function drawSongMap(
  canvas: HTMLCanvasElement,
  chart: Chart,
  track: Track,
  instrument: InstrumentDef,
  timing: Timing,
  view: ViewWindow,
  playheadTick: number,
  engine: AudioEngine,
  width: number,
) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(HEIGHT * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(HEIGHT * dpr);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, HEIGHT);

  ctx.fillStyle = "#0d0d14";
  ctx.fillRect(0, 0, width, HEIGHT);

  const duration = songDuration(chart, timing, engine);
  const xOf = (seconds: number) => (seconds / duration) * width;
  const rows = buildRows(instrument);
  const laneRows = rows.filter((row) => row.laneIndex != null);
  const rowHeight = (HEIGHT - 18) / Math.max(1, laneRows.length);
  const top = 8;

  laneRows.forEach((_row, index) => {
    const y = top + index * rowHeight;
    ctx.fillStyle = "rgba(255,255,255,0.025)";
    ctx.fillRect(0, y, width, rowHeight - 1);
  });

  if (!instrument.hasNotes) {
    const lines = isHarmonyInstrument(instrument.id)
      ? lyricLinesFromEvents(track.events)
      : lyricLines(chart);
    for (const line of lines) {
      const x = xOf(timing.secondsAtTick(line.startTick));
      const endX = xOf(timing.secondsAtTick(line.endTick));
      ctx.fillStyle = "rgba(192,132,252,0.5)";
      ctx.fillRect(x, top + 20, Math.max(2, endX - x), 5);
    }
  }

  for (const note of track.notes) {
    const rowIndex = laneRows.findIndex((row) => row.type === note.type);
    if (rowIndex < 0) continue;
    const x = xOf(timing.secondsAtTick(note.tick));
    const y = top + rowIndex * rowHeight;
    ctx.fillStyle = laneRows[rowIndex].color;
    ctx.globalAlpha = 0.75;
    ctx.fillRect(x, y + 1, Math.max(1, 2), rowHeight - 3);
    ctx.globalAlpha = 1;
  }

  ctx.strokeStyle = "rgba(56,189,248,0.5)";
  ctx.lineWidth = 1;
  for (const event of chart.events) {
    if (!/^section\s+/i.test(event.text)) continue;
    const x = xOf(timing.secondsAtTick(event.tick));
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, top - 4);
    ctx.lineTo(Math.round(x) + 0.5, HEIGHT - 8);
    ctx.stroke();
  }

  const viewStart = xOf(view.startTime);
  const viewEnd = xOf(view.startTime + width / view.pxPerSecond);
  ctx.fillStyle = "rgba(255,255,255,0.06)";
  ctx.fillRect(viewStart, 0, Math.max(4, viewEnd - viewStart), HEIGHT);
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.strokeRect(
    Math.round(viewStart) + 0.5,
    0.5,
    Math.max(4, viewEnd - viewStart) - 1,
    HEIGHT - 1,
  );

  const playhead =
    engine.playing
      ? engine.position - chart.meta.offset
      : timing.secondsAtTick(playheadTick);
  const px = xOf(Math.max(0, playhead));
  ctx.strokeStyle = "#f5f3ff";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(Math.round(px) + 0.5, 0);
  ctx.lineTo(Math.round(px) + 0.5, HEIGHT);
  ctx.stroke();

  ctx.fillStyle = "#6b6b82";
  ctx.font = "9px ui-monospace, monospace";
  ctx.fillText("0:00", 4, HEIGHT - 2);
  const total = `${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, "0")}`;
  ctx.fillText(total, width - ctx.measureText(total).width - 4, HEIGHT - 2);
}
