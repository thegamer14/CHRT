import JSZip from "jszip";
import { createEmptyChart, ensureTrack, uid } from "../core/types";
import {
  applyIni,
  audioLabel,
  buildSongZip,
  filterChartInstruments,
  pickSongAudio,
  readSongZip,
} from "./package";
import { isStfsPackage, readSongDta, readStfsPackage } from "./stfs";

let failures = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  if (condition) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
  }
}

console.log("\n[song package export/import]");
const chart = createEmptyChart();
chart.meta.name = "Package Test";
chart.meta.artist = "CHRT";
const expert = ensureTrack(chart, "guitar", "Expert");
expert.notes.push({ id: uid(), tick: 0, type: 0, length: 0 });
expert.notes.push({ id: uid(), tick: 192, type: 2, length: 96 });
ensureTrack(chart, "drums", "Hard").notes.push({ id: uid(), tick: 0, type: 0, length: 0 });

const zipBlob = await buildSongZip({
  chart,
  folderName: "Package Test",
  audio: {
    blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/ogg" }),
    name: "song.ogg",
    stems: null,
  },
  songLengthSeconds: 95,
});
check("zip produced", zipBlob.size > 100, zipBlob.size);

const imported = await readSongZip(new File([zipBlob], "Package Test.zip", { type: "application/zip" }));
check("folder name recovered", imported.folderName === "Package Test", imported.folderName);
check("meta recovered", imported.chart.meta.name === "Package Test", imported.chart.meta.name);
check("audio recovered", imported.audio?.name === "song.ogg", imported.audio?.name);
check("no warnings", imported.warnings.length === 0, imported.warnings);

const importedGuitar = imported.chart.tracks.find(
  (track) => track.instrument === "guitar" && track.difficulty === "Expert",
);
check("guitar notes recovered", importedGuitar?.notes.length === 2, importedGuitar?.notes.length);
check("sustain recovered", importedGuitar?.notes[1]?.length === 96, importedGuitar?.notes[1]);
check(
  "drums notes recovered",
  imported.chart.tracks.find((track) => track.instrument === "drums" && track.difficulty === "Hard")
    ?.notes.length === 1,
);

const noAudioZip = await buildSongZip({
  chart,
  folderName: "No Audio",
  audio: null,
  songLengthSeconds: 60,
});
const reimported = await readSongZip(new File([noAudioZip], "No Audio.zip"));
check("chart without audio still imports", reimported.chart.meta.name === "Package Test");
check("missing audio reported", reimported.audio === null);

console.log("\n[song.ini offset keys]");
const offsetBase = () => {
  const value = createEmptyChart();
  value.meta.offset = 0.25;
  return value;
};
check("delay 0 keeps the chart offset", applyIni(offsetBase(), "[Song]\ndelay = 0\n").meta.offset === 0.25);
check(
  "negative delay moves notes earlier",
  Math.abs(applyIni(offsetBase(), "[Song]\ndelay = -150\n").meta.offset + 0.15) < 1e-9,
);
check("old offset key still applies", applyIni(offsetBase(), "[Song]\noffset = 400\n").meta.offset === 0.4);
const offsetZip = await buildSongZip({
  chart: offsetBase(),
  folderName: "Offset Test",
  audio: null,
  songLengthSeconds: 90,
});
const offsetImport = await readSongZip(new File([offsetZip], "Offset Test.zip"));
check(
  "zip export keeps the offset",
  Math.abs(offsetImport.chart.meta.offset - 0.25) < 1e-9,
  offsetImport.chart.meta.offset,
);

console.log("\n[stem song folders]");
const stemBlob = (bytes: number[]) => new Blob([new Uint8Array(bytes)], { type: "audio/ogg" });
const songAudio = pickSongAudio([
  { path: "The Stage/vocals.ogg", blob: stemBlob([4, 4]) },
  { path: "The Stage/drums.ogg", blob: stemBlob([3, 3]) },
  { path: "The Stage/album.png", blob: new Blob([new Uint8Array([9])]) },
  { path: "The Stage/guitar.ogg", blob: stemBlob([2, 2]) },
  { path: "The Stage/song.ogg", blob: stemBlob([1, 1]) },
]);
check("stems detected", songAudio?.stems?.length === 4, songAudio?.stems?.map((stem) => stem.name));
check("song stem is primary", songAudio?.name === "song.ogg", songAudio?.name);
check(
  "stems are in chart order",
  songAudio?.stems?.map((stem) => stem.name).join(",") === "song.ogg,guitar.ogg,drums.ogg,vocals.ogg",
  songAudio?.stems?.map((stem) => stem.name),
);
check("stem label lists the count", audioLabel(songAudio) === "song.ogg + 3 stems", audioLabel(songAudio));
const preferredStems = pickSongAudio([
  { path: "Song/drums.ogg", blob: stemBlob([3]) },
  { path: "Song/drums.opus", blob: stemBlob([8]) },
  { path: "Song/guitar.ogg", blob: stemBlob([2]) },
]);
check(
  "duplicate stem formats pick one",
  preferredStems?.stems?.length === 2 && preferredStems.stems[1]?.name === "drums.opus",
  preferredStems?.stems?.map((stem) => stem.name),
);
check(
  "stems from another folder are not mixed in",
  preferredStems?.stems?.map((stem) => stem.name).join(",") === "guitar.ogg,drums.opus",
  preferredStems?.stems?.map((stem) => stem.name),
);
const singleAudio = pickSongAudio([{ path: "Song/preview.ogg", blob: stemBlob([7]) }]);
check("single audio is not stems", singleAudio?.name === "preview.ogg" && singleAudio.stems === null, singleAudio?.name);
const songWithPreview = pickSongAudio([
  { path: "Song/preview.ogg", blob: stemBlob([7]) },
  { path: "Song/song.ogg", blob: stemBlob([1]) },
]);
check(
  "song file wins over other audio",
  songWithPreview?.name === "song.ogg" && songWithPreview.stems === null,
  songWithPreview?.name,
);

const stemChart = offsetBase();
stemChart.meta.offset = 0.84;
const stemFiles = [
  { name: "song.ogg", blob: stemBlob([10, 11]) },
  { name: "guitar.ogg", blob: stemBlob([20, 21]) },
  { name: "drums.ogg", blob: stemBlob([30, 31]) },
  { name: "vocals.ogg", blob: stemBlob([40, 41]) },
];
const stemZip = await buildSongZip({
  chart: stemChart,
  folderName: "Stem Test",
  audio: { blob: stemFiles[0].blob, name: "song.ogg", stems: stemFiles },
  songLengthSeconds: 90,
});
const stemEntries = await JSZip.loadAsync(stemZip);
check(
  "export writes every stem",
  ["song.ogg", "guitar.ogg", "drums.ogg", "vocals.ogg"].every(
    (name) => stemEntries.file(`Stem Test/${name}`) != null,
  ),
  Object.keys(stemEntries.files),
);
const stemChartText = await stemEntries.file("Stem Test/notes.chart")?.async("string");
check("chart points at the song stem", stemChartText?.includes('MusicStream = "song.ogg"') === true);
const stemIniText = await stemEntries.file("Stem Test/song.ini")?.async("string");
check("stem export keeps delay", stemIniText?.includes("delay = 840") === true, stemIniText);
const stemImport = await readSongZip(new File([stemZip], "Stem Test.zip"));
check("stem zip reimports all stems", stemImport.audio?.stems?.length === 4, stemImport.audio?.stems?.length);
check("stem zip keeps the primary stem", stemImport.audio?.name === "song.ogg", stemImport.audio?.name);
check("stem zip keeps the offset", Math.abs(stemImport.chart.meta.offset - 0.84) < 1e-9, stemImport.chart.meta.offset);

const guitarOnlyStems = [
  { name: "guitar.ogg", blob: stemBlob([20, 21]) },
  { name: "drums.ogg", blob: stemBlob([30, 31]) },
];
const noSongZip = await buildSongZip({
  chart,
  folderName: "No Song Stem",
  audio: { blob: guitarOnlyStems[0].blob, name: "guitar.ogg", stems: guitarOnlyStems },
  songLengthSeconds: 60,
});
const noSongEntries = await JSZip.loadAsync(noSongZip);
check(
  "stems without song keep their names",
  noSongEntries.file("No Song Stem/guitar.ogg") != null &&
    noSongEntries.file("No Song Stem/drums.ogg") != null &&
    noSongEntries.file("No Song Stem/song.ogg") == null,
  Object.keys(noSongEntries.files),
);

console.log("\n[export instrument filter]");
const guitarOnly = filterChartInstruments(chart, ["guitar"]);
check(
  "filter keeps chosen instrument",
  guitarOnly.tracks.every((track) => track.instrument === "guitar") && guitarOnly.tracks.length > 0,
  guitarOnly.tracks.map((track) => track.instrument),
);
check("filter leaves the source chart alone", chart.tracks.some((track) => track.instrument === "drums"));
check("filter keeps metadata", guitarOnly.meta.name === "Package Test");
const filteredZip = await buildSongZip({
  chart: guitarOnly,
  folderName: "Guitar Only",
  audio: null,
  songLengthSeconds: 60,
});
const filteredImport = await readSongZip(new File([filteredZip], "Guitar Only.zip"));
check(
  "filtered export drops drums",
  filteredImport.chart.tracks.every(
    (track) => track.instrument !== "drums" || track.notes.length === 0,
  ),
);

console.log("\n[STFS packages]");

function buildStfs(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const block = 0x1000;
  const table = 0xc000;
  const total = table + (files.length + 2) * block;
  const bytes = new Uint8Array(total);
  bytes.set([0x43, 0x4f, 0x4e, 0x20], 0);
  const writeEntry = (index: number, name: string, directory: boolean, blocks: number, start: number) => {
    const offset = table + index * 0x40;
    for (let i = 0; i < name.length; i++) bytes[offset + i] = name.charCodeAt(i);
    bytes[offset + 0x28] = (directory ? 0x80 : 0) | name.length;
    bytes[offset + 0x29] = blocks & 0xff;
    bytes[offset + 0x2a] = (blocks >> 8) & 0xff;
    bytes[offset + 0x2b] = (blocks >> 16) & 0xff;
    bytes[offset + 0x2f] = start & 0xff;
    bytes[offset + 0x30] = (start >> 8) & 0xff;
    bytes[offset + 0x31] = (start >> 16) & 0xff;
  };
  writeEntry(0, "songs", true, 0, 0);
  files.forEach((file, index) => {
    const blocks = Math.max(1, Math.ceil(file.data.length / block));
    const start = 1 + index;
    writeEntry(index + 1, file.name, false, blocks, start);
    bytes.set(file.data, table + start * block);
  });
  return bytes;
}

const midiBytes = new Uint8Array([
  0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96,
  0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4, 0, 0xff, 0x2f, 0,
]);
const dtaBytes = new TextEncoder().encode(
  "(\r\n   'song'\r\n   (\r\n      'name'\r\n      \"STFS Probe\"\r\n   )\r\n   (\r\n      'artist'\r\n      \"Test Artist\"\r\n   )\r\n)",
);
const stfs = buildStfs([
  { name: "notes.mid", data: midiBytes },
  { name: "songs.dta", data: dtaBytes },
]);
check("stfs magic recognised", isStfsPackage(stfs));
const parsed = readStfsPackage(stfs);
check("stfs lists its files", parsed.files.length === 2, parsed.files.map((file) => file.name));
check(
  "stfs keeps the midi",
  parsed.files[0]?.name === "notes.mid" && parsed.files[0].data.length === midiBytes.length,
  parsed.files[0]?.data.length,
);
check("stfs trims block padding", parsed.files[1]?.data.length === dtaBytes.length, parsed.files[1]?.data.length);
const dta = readSongDta(new TextDecoder().decode(parsed.files[1]?.data ?? new Uint8Array()));
check("dta title read", dta.name === "STFS Probe", dta);
check("dta artist read", dta.artist === "Test Artist", dta);
check("zip is not an stfs package", !isStfsPackage(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0])));

if (failures > 0) {
  console.error(`\n${failures} package check(s) failed.`);
  throw new Error(`${failures} package self-test failure(s)`);
}
console.log("\nAll package self-tests passed.\n");
