import { useRef, useState } from "react";
import { AUDIO_ACCEPT, filesToNamedFiles, namedFilesFromDataTransfer, type NamedFile } from "../../io/package";
import { Button, Modal } from "../ui";

export function ImportDialog({
  onClose,
  onFiles,
  busy,
  error,
  warnings,
}: {
  onClose(): void;
  onFiles(files: NamedFile[]): void;
  busy: boolean;
  error: string | null;
  warnings: string[];
}) {
  const [dragging, setDragging] = useState(false);
  const filesRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLInputElement | null>(null);

  const handleFiles = (files: FileList | File[] | null) => {
    if (!files || !files.length) return;
    onFiles(filesToNamedFiles(files));
  };

  return (
    <Modal
      title="Import a song"
      subtitle="Song folders, zips, .chart or .mid charts, TTML lyrics, audio, or a CHRT project."
      onClose={onClose}
      wide
    >
      <div
        className={`dropzone ${dragging ? "is-drag" : ""}`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={async (event) => {
          event.preventDefault();
          setDragging(false);
          const files = await namedFilesFromDataTransfer(event.dataTransfer);
          if (files.length) onFiles(files);
        }}
      >
        <div className="dropzone-icon">⇪</div>
        <p className="dropzone-title">Drop your song here</p>
        <p className="dropzone-sub">
          A Clone Hero song folder (notes.chart or notes.mid + song.ogg), a .zip of one, a bare
          chart, a Guitar Pro / MusicXML score, a TTML lyric file, or just an audio file.
        </p>
        <div className="dropzone-actions">
          <Button onClick={() => filesRef.current?.click()}>Choose files</Button>
          <Button variant="subtle" onClick={() => folderRef.current?.click()}>
            Choose song folder
          </Button>
          <Button variant="ghost" onClick={() => audioRef.current?.click()}>
            Audio only
          </Button>
        </div>
      </div>

      <input
        ref={filesRef}
        type="file"
        multiple
        hidden
        accept=".chart,.mid,.midi,.ttml,.xml,.musicxml,.mxl,.gp,.gp3,.gp4,.gp5,.gpx,.ini,.zip,.chrt,audio/*"
        onChange={(event) => {
          handleFiles(event.target.files);
          event.target.value = "";
        }}
      />
      <input
        ref={folderRef}
        type="file"
        hidden
        multiple
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        onChange={(event) => {
          handleFiles(event.target.files);
          event.target.value = "";
        }}
      />
      <input
        ref={audioRef}
        type="file"
        hidden
        accept={AUDIO_ACCEPT}
        onChange={(event) => {
          handleFiles(event.target.files);
          event.target.value = "";
        }}
      />

      {busy && <p className="notice">Loading…</p>}
      {error && <p className="warning">{error}</p>}
      {warnings.length > 0 && (
        <div className="warning">
          <strong>Imported with warnings</strong>
          <ul>
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="import-notes">
        <div>
          <h4>Folder layout Clone Hero expects</h4>
          <pre>{`Song Folder/
  notes.chart
  song.ini
  song.ogg  (or .mp3 / .wav)`}</pre>
        </div>
        <div>
          <h4>What CHRT does with it</h4>
          <ul>
            <li>
              Parses <code>notes.chart</code> or <code>notes.mid</code> — every instrument,
              difficulty, star power phrase and lyric.
            </li>
            <li>Uses song.ini metadata over the chart header, like Clone Hero.</li>
            <li>Computes a zoomable waveform from the audio file.</li>
            <li>TTML lyric files are converted to Clone Hero phrase/lyric events.</li>
          </ul>
        </div>
      </div>
    </Modal>
  );
}
