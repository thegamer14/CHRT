
const MUSICBRAINZ = "https://musicbrainz.org/ws/2";
const COVER_ART = "https://coverartarchive.org";
const LRCLIB = "https://lrclib.net/api";

export interface SongMatch {
  recordingId: string;
  title: string;
  artist: string;
  album: string;
  year: string;
  releaseId: string | null;
  releaseGroupId?: string | null;
  coverUrl?: string | null;
  score: number;
}

interface MbRecording {
  id?: string;
  title?: string;
  score?: number;
  "artist-credit"?: { name?: string }[];
  releases?: {
    id?: string;
    title?: string;
    date?: string;
    "release-group"?: {
      "primary-type"?: string;
      "first-release-date"?: string;
    };
  }[];
}

function cleanArtist(credit: { name?: string }[] | undefined): string {
  return (credit ?? []).map((entry) => entry.name ?? "").join("").trim();
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const COMPILATION_HINT =
  /\b(best|greatest|hits|collection|anthology|essential|megamix|mix|party|ultimate|gold|classics?|compilation|top \d+|now that|superstars?)\b/i;

interface ItunesResult {
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  releaseDate?: string;
  artworkUrl100?: string;
  trackId?: number;
}

async function searchItunes(title: string, artist: string): Promise<SongMatch[]> {
  const term = `${title} ${artist}`.trim();
  const response = await fetch(
    `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=12&country=US`,
  );
  if (!response.ok) return [];
  const data = (await response.json()) as { results?: ItunesResult[] };
  const wanted = normalizeText(title);
  const wantedArtist = normalizeText(artist);
  return (data.results ?? [])
    .filter((entry) => entry.trackName && entry.collectionName)
    .filter((entry) => {
      const track = normalizeText(entry.trackName ?? "");
      return track === wanted || track.includes(wanted) || wanted.includes(track);
    })
    .filter((entry) => {
      if (!wantedArtist) return true;
      const found = normalizeText(entry.artistName ?? "");
      return found.includes(wantedArtist) || wantedArtist.includes(found);
    })
    .sort((a, b) => {
      const penaltyA = COMPILATION_HINT.test(a.collectionName ?? "") ? 1 : 0;
      const penaltyB = COMPILATION_HINT.test(b.collectionName ?? "") ? 1 : 0;
      if (penaltyA !== penaltyB) return penaltyA - penaltyB;
      return (a.releaseDate ?? "9999").localeCompare(b.releaseDate ?? "9999");
    })
    .map((entry) => ({
      recordingId: String(entry.trackId ?? ""),
      title: entry.trackName ?? title,
      artist: entry.artistName ?? artist,
      album: (entry.collectionName ?? "")
        .replace(/\s*\([^)]*(?:remaster|deluxe|edition|anniversary|bonus)[^)]*\)\s*$/i, "")
        .trim(),
      year: (entry.releaseDate ?? "").slice(0, 4),
      releaseId: null,
      releaseGroupId: null,
      coverUrl: entry.artworkUrl100
        ? entry.artworkUrl100.replace(/100x100bb\.jpg$/i, "600x600bb.jpg")
        : null,
      score: 100,
    }));
}

export async function searchSong(title: string, artist: string): Promise<SongMatch[]> {
  try {
    const matches = await searchItunes(title, artist);
    if (matches.length) return matches;
  } catch {
  }
  return searchMusicBrainz(title, artist);
}

async function searchMusicBrainz(title: string, artist: string): Promise<SongMatch[]> {
  const query = `recording:"${title.replace(/"/g, "")}"${
    artist ? ` AND artist:"${artist.replace(/"/g, "")}"` : ""
  }`;
  const url = `${MUSICBRAINZ}/recording/?query=${encodeURIComponent(query)}&fmt=json&limit=8`;
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`MusicBrainz returned ${response.status}. Try again in a minute.`);
  }
  const data = (await response.json()) as { recordings?: MbRecording[] };
  const matches: SongMatch[] = [];
  for (const recording of data.recordings ?? []) {
    const release = [...(recording.releases ?? [])].sort((a, b) => {
      const typeRank = (value: typeof a) =>
        value["release-group"]?.["primary-type"] === "Album" ? 0 : 1;
      const firstA = a["release-group"]?.["first-release-date"] ?? a.date ?? "9999";
      const firstB = b["release-group"]?.["first-release-date"] ?? b.date ?? "9999";
      return typeRank(a) - typeRank(b) || firstA.localeCompare(firstB);
    })[0];
    if (!release) continue;
    const year = (
      release["release-group"]?.["first-release-date"] ??
      release.date ??
      ""
    ).slice(0, 4);
    matches.push({
      recordingId: recording.id ?? "",
      title: recording.title ?? title,
      artist: cleanArtist(recording["artist-credit"]) || artist,
      album: release.title ?? "",
      year,
      releaseId: release.id ?? null,
      score: recording.score ?? 0,
    });
  }
  return matches;
}

export interface ReleaseDetails {
  album: string;
  year: string;
  releaseGroupId: string;
}

export async function lookupReleaseDetails(recordingId: string): Promise<ReleaseDetails | null> {
  if (!recordingId) return null;
  const response = await fetch(
    `${MUSICBRAINZ}/recording/${recordingId}?inc=releases+release-groups&fmt=json`,
    { headers: { Accept: "application/json" } },
  );
  if (!response.ok) return null;
  const data = (await response.json()) as {
    releases?: {
      date?: string;
      "release-group"?: {
        id?: string;
        title?: string;
        "primary-type"?: string;
        "secondary-types"?: string[];
        "first-release-date"?: string;
      };
    }[];
  };

  const groups = new Map<string, ReleaseDetails>();
  for (const release of data.releases ?? []) {
    const group = release["release-group"];
    if (!group?.id) continue;
    if (group["primary-type"] && group["primary-type"] !== "Album") continue;
    if ((group["secondary-types"] ?? []).length) continue;
    const year = (group["first-release-date"] ?? release.date ?? "").slice(0, 4);
    const existing = groups.get(group.id);
    if (!existing || (year && existing.year && year < existing.year)) {
      groups.set(group.id, { album: group.title ?? "", year, releaseGroupId: group.id });
    }
  }

  const best = [...groups.values()].sort((a, b) => a.year.localeCompare(b.year))[0];
  return best ?? null;
}

export async function fetchCover(releaseId: string): Promise<Blob | null> {
  const response = await fetch(`${COVER_ART}/release/${releaseId}/front-500`, {
    redirect: "follow",
  });
  if (!response.ok) return null;
  const blob = await response.blob();
  return blob.type.startsWith("image/") ? blob : null;
}

export async function fetchCoverGroup(releaseGroupId: string): Promise<Blob | null> {
  const response = await fetch(`${COVER_ART}/release-group/${releaseGroupId}/front-500`, {
    redirect: "follow",
  });
  if (!response.ok) return null;
  const blob = await response.blob();
  return blob.type.startsWith("image/") ? blob : null;
}

export async function fetchImage(url: string): Promise<Blob | null> {
  try {
    const response = await fetch(url, { mode: "cors" });
    if (!response.ok) return null;
    const blob = await response.blob();
    return blob.type.startsWith("image/") ? blob : null;
  } catch {
    return null;
  }
}

export interface LyricLookup {
  synced: string | null;
  plain: string | null;
}

export async function findLyrics(artist: string, title: string): Promise<LyricLookup | null> {
  const url = `${LRCLIB}/get?artist_name=${encodeURIComponent(artist)}&track_name=${encodeURIComponent(title)}`;
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (response.status === 404) {
    const search = await fetch(
      `${LRCLIB}/search?track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist)}`,
      { headers: { Accept: "application/json" } },
    );
    if (!search.ok) return null;
    const results = (await search.json()) as {
      syncedLyrics?: string | null;
      plainLyrics?: string | null;
    }[];
    const match = results.find((entry) => entry.syncedLyrics);
    return match
      ? { synced: match.syncedLyrics ?? null, plain: match.plainLyrics ?? null }
      : null;
  }
  if (!response.ok) {
    throw new Error(`Lyrics service returned ${response.status}.`);
  }
  const data = (await response.json()) as {
    syncedLyrics?: string | null;
    plainLyrics?: string | null;
  };
  return { synced: data.syncedLyrics ?? null, plain: data.plainLyrics ?? null };
}

export interface ParsedLyricLine {
  seconds: number;
  text: string;
}

export function parseLrc(source: string): ParsedLyricLine[] {
  const out: ParsedLyricLine[] = [];
  for (const raw of source.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d{1,2}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, "").trim();
    if (!text) continue;
    for (const stamp of stamps) {
      const minutes = Number.parseInt(stamp[1], 10);
      const seconds = Number.parseFloat(stamp[2].replace(":", "."));
      if (!Number.isFinite(minutes) || !Number.isFinite(seconds)) continue;
      out.push({ seconds: minutes * 60 + seconds, text });
    }
  }
  return out.sort((a, b) => a.seconds - b.seconds);
}

export function lrcToLyricLines(
  source: string,
  tickAt: (seconds: number) => number,
  offset = 0,
): { startTick: number; endTick: number; words: { tick: number; text: string }[] }[] {
  const parsed = parseLrc(source);
  return parsed.map((line, index) => {
    const start = tickAt(line.seconds - offset);
    const nextStart = parsed[index + 1]
      ? tickAt(parsed[index + 1].seconds - offset)
      : start + 4 * 192;
    const words = line.text.split(/\s+/).filter(Boolean);
    const span = Math.max(1, nextStart - start);
    return {
      startTick: Math.max(0, Math.round(start)),
      endTick: Math.max(Math.round(start) + 1, Math.round(nextStart - span * 0.08)),
      words: words.map((word, wordIndex) => ({
        tick: Math.max(0, Math.round(start + (span * wordIndex) / Math.max(1, words.length))),
        text: `${word}${wordIndex === words.length - 1 ? "" : " "}`,
      })),
    };
  });
}

export function plainLyricPreview(plain: string | null): string {
  return (plain ?? "").split(/\r?\n/).find((line) => line.trim()) ?? "";
}
