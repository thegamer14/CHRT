import { useEffect, useState } from "react";
import { SNAP_DIVISIONS, SNAP_LABELS } from "../core/chartConstants";
import { formatTime, type Timing } from "../core/timing";
import type { AudioEngine } from "../audio/engine";
import { PauseIcon, PlayIcon, StopIcon } from "./ui";

export interface ToolbarProps {
  engine: AudioEngine;
  timing: Timing;
  offsetSeconds: number;
  playheadTick: number;
  playing: boolean;
  hasAudio: boolean;
  onPlayToggle(): void;
  onStop(): void;
  onGoStart(): void;
  snap: number;
  onSnapChange(snap: number): void;
  zoomIn(): void;
  zoomOut(): void;
  zoomLabel: string;
  follow: boolean;
  onFollowChange(follow: boolean): void;
  rate: number;
  onRateChange(rate: number): void;
  volume: number;
  onVolumeChange(volume: number): void;
}

function TimeReadout({
  engine,
  timing,
  offsetSeconds,
  playheadTick,
  playing,
}: {
  engine: AudioEngine;
  timing: Timing;
  offsetSeconds: number;
  playheadTick: number;
  playing: boolean;
}) {
  const [, force] = useState(0);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => force((value) => value + 1), 60);
    return () => window.clearInterval(id);
  }, [playing]);

  const chartSeconds = playing ? engine.position - offsetSeconds : timing.secondsAtTick(playheadTick);
  const total = engine.buffer || engine.duration ? engine.duration - offsetSeconds : 0;

  return (
    <div className="readout">
      <span className="readout-time">{formatTime(Math.max(0, chartSeconds))}</span>
      <span className="readout-total">/ {formatTime(Math.max(0, total))}</span>
      <span className="readout-pos">{timing.positionLabel(playheadTick)}</span>
    </div>
  );
}

export function Toolbar(props: ToolbarProps) {
  return (
    <div className="toolbar">
      <div className="transport">
        <button className="play-btn" onClick={props.onPlayToggle} title="Play / pause (Space)">
          {props.playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button className="icon-btn" onClick={props.onStop} title="Stop">
          <StopIcon />
        </button>
        <button className="icon-btn text-icon" onClick={props.onGoStart} title="Go to start (Home)">
          ⏮
        </button>
      </div>

      <TimeReadout
        engine={props.engine}
        timing={props.timing}
        offsetSeconds={props.offsetSeconds}
        playheadTick={props.playheadTick}
        playing={props.playing}
      />

      <div className="toolbar-sep" />

      <label className="inline-field" title="Grid subdivision for placing notes">
        <span>Snap</span>
        <select value={props.snap} onChange={(event) => props.onSnapChange(Number(event.target.value))}>
          {SNAP_DIVISIONS.map((division) => (
            <option key={division} value={division}>
              {SNAP_LABELS[division]}
            </option>
          ))}
        </select>
      </label>

      <div className="toolbar-sep" />

      <div className="zoom-group">
        <button className="icon-btn" onClick={props.zoomOut} title="Zoom out (Ctrl+wheel)">
          −
        </button>
        <span className="zoom-label">{props.zoomLabel}</span>
        <button className="icon-btn" onClick={props.zoomIn} title="Zoom in (Ctrl+wheel)">
          +
        </button>
      </div>

      <button
        className={`chip-btn ${props.follow ? "is-on" : ""}`}
        onClick={() => props.onFollowChange(!props.follow)}
        title="Keep the playhead in view during playback"
      >
        Follow
      </button>

      <div className="toolbar-spacer" />

      <label className="inline-field" title="Playback speed">
        <span>Speed</span>
        <select value={props.rate} onChange={(event) => props.onRateChange(Number(event.target.value))}>
          <option value={1}>1×</option>
          <option value={0.75}>0.75×</option>
          <option value={0.5}>0.5×</option>
          <option value={0.35}>0.35×</option>
        </select>
      </label>

      <label className="volume-field" title="Preview volume">
        <span>Vol</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={props.volume}
          onChange={(event) => props.onVolumeChange(Number(event.target.value))}
        />
      </label>
    </div>
  );
}
