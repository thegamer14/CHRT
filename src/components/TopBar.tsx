import { Button, Logo, UndoIcon } from "./ui";

export interface TopBarProps {
  projectName: string;
  onProjectNameChange(name: string): void;
  onNew(): void;
  onImport(): void;
  onAutoChart(): void;
  onExport(): void;
  onHelp(): void;
  onUndo(): void;
  onRedo(): void;
  canUndo: boolean;
  canRedo: boolean;
  audioName: string;
}

export function TopBar(props: TopBarProps) {
  return (
    <header className="topbar">
      <div className="brand">
        <Logo />
        <div className="brand-text">
          <strong>CHRT</strong>
          <span>Clone Hero chart editor</span>
        </div>
      </div>

      <div className="project-name">
        <span className="project-label">PROJECT</span>
        <input
          value={props.projectName}
          onChange={(event) => props.onProjectNameChange(event.target.value)}
          spellCheck={false}
          aria-label="Project name"
        />
        <span className="audio-chip" title={props.audioName || "No audio loaded"}>
          {props.audioName ? `♪ ${props.audioName}` : "no audio"}
        </span>
      </div>

      <div className="topbar-actions">
        <div className="undo-group">
          <button
            className="icon-btn"
            onClick={props.onUndo}
            disabled={!props.canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
          >
            <UndoIcon />
          </button>
          <button
            className="icon-btn"
            onClick={props.onRedo}
            disabled={!props.canRedo}
            title="Redo (Ctrl+Shift+Z)"
            aria-label="Redo"
          >
            <UndoIcon flip />
          </button>
        </div>
        <Button variant="ghost" onClick={props.onNew}>
          New
        </Button>
        <Button variant="ghost" onClick={props.onHelp} title="Shortcuts and format notes">
          Help
        </Button>
        <Button onClick={props.onAutoChart} title="Generate notes from a MIDI file">
          Auto-chart
        </Button>
        <Button onClick={props.onImport}>Import</Button>
        <Button variant="primary" onClick={props.onExport}>
          Export
        </Button>
      </div>
    </header>
  );
}
