import type { LyricLineInput } from "./lyrics";
import type { Timing } from "./timing";

interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: (XmlNode | string)[];
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

export function parseXml(source: string): XmlNode {
  const root: XmlNode = { name: "#root", attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  let index = 0;

  while (index < source.length) {
    const open = source.indexOf("<", index);
    if (open < 0) {
      const text = source.slice(index).trim();
      if (text) stack[stack.length - 1].children.push(decodeEntities(text));
      break;
    }
    if (open > index) {
      const text = source.slice(index, open);
      if (text.trim()) stack[stack.length - 1].children.push(decodeEntities(text));
    }

    if (source.startsWith("<!--", open)) {
      const end = source.indexOf("-->", open);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", open)) {
      const end = source.indexOf("]]>", open);
      const text = source.slice(open + 9, end < 0 ? source.length : end);
      stack[stack.length - 1].children.push(text);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<?", open) || source.startsWith("<!", open)) {
      const end = source.indexOf(">", open);
      index = end < 0 ? source.length : end + 1;
      continue;
    }

    const close = source.indexOf(">", open);
    if (close < 0) break;
    const raw = source.slice(open + 1, close);
    index = close + 1;

    if (raw.startsWith("/")) {
      const name = raw.slice(1).trim();
      for (let depth = stack.length - 1; depth > 0; depth--) {
        if (stack[depth].name === name) {
          stack.length = depth;
          break;
        }
      }
      continue;
    }

    const selfClosing = raw.endsWith("/");
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const spaceAt = body.search(/\s/);
    const name = (spaceAt < 0 ? body : body.slice(0, spaceAt)).trim();
    const attrs: Record<string, string> = {};
    if (spaceAt >= 0) {
      const pattern = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let match: RegExpExecArray | null;
      const attrText = body.slice(spaceAt);
      while ((match = pattern.exec(attrText))) {
        attrs[match[1]] = decodeEntities(match[3] ?? match[4] ?? "");
      }
    }

    const node: XmlNode = { name, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }

  return root;
}

function attr(node: XmlNode, ...names: string[]): string | undefined {
  for (const name of names) {
    if (node.attrs[name] != null) return node.attrs[name];
    const lower = name.toLowerCase();
    const found = Object.keys(node.attrs).find((key) => key.toLowerCase() === lower);
    if (found) return node.attrs[found];
  }
  return undefined;
}

export function parseTtmlTime(value: string | undefined): number | null {
  if (!value) return null;
  const text = value.trim();
  if (!text) return null;
  if (/s$/i.test(text)) {
    const seconds = Number.parseFloat(text.slice(0, -1));
    return Number.isFinite(seconds) ? seconds : null;
  }
  const parts = text.split(":");
  const numbers = parts.map((part) => Number.parseFloat(part));
  if (numbers.some((number) => !Number.isFinite(number))) return null;
  if (parts.length === 1) return numbers[0];
  if (parts.length === 2) return numbers[0] * 60 + numbers[1];
  if (parts.length === 3) return numbers[0] * 3600 + numbers[1] * 60 + numbers[2];
  return null;
}

export interface TtmlWord {
  seconds: number;
  text: string;
}

export interface TtmlLine {
  start: number;
  end: number;
  words: TtmlWord[];
}

export interface TtmlParseResult {
  lines: TtmlLine[];
  title: string;
  artist: string;
  warnings: string[];
}

function textOf(node: XmlNode | string): string {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function collect(node: XmlNode, name: string, out: XmlNode[] = []): XmlNode[] {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (child.name.toLowerCase() === name) out.push(child);
    collect(child, name, out);
  }
  return out;
}

function role(node: XmlNode): string {
  return (attr(node, "ttm:role", "role") ?? "").toLowerCase();
}

export function parseTtml(source: string): TtmlParseResult {
  const warnings: string[] = [];
  const root = parseXml(source);
  const tt = collect(root, "tt")[0] ?? root;
  const title = textOf(collect(tt, "ttm:title")[0] ?? { name: "", attrs: {}, children: [] }).trim();
  const artist = textOf(collect(tt, "ttm:name")[0] ?? { name: "", attrs: {}, children: [] }).trim();

  const timing = (attr(tt, "itunes:timing", "timing") ?? "Word").toLowerCase();
  const paragraphs = collect(tt, "p");
  const lines: TtmlLine[] = [];
  let backing = 0;

  for (const paragraph of paragraphs) {
    const start = parseTtmlTime(attr(paragraph, "begin"));
    if (start == null) continue;
    const paragraphEnd = parseTtmlTime(attr(paragraph, "end"));

    const spans: XmlNode[] = [];
    for (const child of paragraph.children) {
      if (typeof child === "string") continue;
      if (child.name.toLowerCase() !== "span") continue;
      const childRole = role(child);
      if (childRole === "x-translation" || childRole === "x-roman") continue;
      if (childRole === "x-bg") {
        backing += 1;
        continue;
      }
      if (attr(child, "begin") && attr(child, "end")) spans.push(child);
    }

    const words: TtmlWord[] = [];
    if (timing === "word" && spans.length) {
      spans.forEach((span, index) => {
        const seconds = parseTtmlTime(attr(span, "begin"));
        const end = parseTtmlTime(attr(span, "end"));
        if (seconds == null || end == null) return;
        const raw = textOf(span);
        const text = raw.replace(/\s+/g, " ").trim();
        if (!text) return;
        const next = spans[index + 1];
        const nextRaw = next ? textOf(next) : "";
        const joins =
          !/\s$/.test(raw) && !/^\s/.test(nextRaw) && next != null && text.length > 0;
        words.push({ seconds, text: joins ? `${text}-` : `${text} ` });
      });
    }

    if (!words.length) {
      const text = textOf(paragraph).replace(/\s+/g, " ").trim();
      if (!text) continue;
      words.push({ seconds: start, text: `${text} ` });
    }

    const lastWord = words[words.length - 1];
    const end = paragraphEnd ?? (lastWord ? lastWord.seconds + 0.6 : start + 1);
    lines.push({ start, end: Math.max(start + 0.05, end), words });
  }

  if (!lines.length) warnings.push("No timed lyric lines were found in this TTML file.");
  if (backing) warnings.push(`${backing} backing-vocal line(s) skipped — Clone Hero has one lyric lane.`);

  return { lines, title, artist, warnings };
}

export function ttmlToLyricLines(
  result: TtmlParseResult,
  timing: Timing,
  offset = 0,
): LyricLineInput[] {
  return result.lines.map((line) => {
    const startTick = Math.max(0, Math.round(timing.tickAtSeconds(line.start - offset)));
    const endTick = Math.max(startTick + 1, Math.round(timing.tickAtSeconds(line.end - offset)));
    return {
      startTick,
      endTick,
      words: line.words.map((word) => ({
        tick: Math.max(0, Math.round(timing.tickAtSeconds(word.seconds - offset))),
        text: word.text,
      })),
    };
  });
}

export function isTtmlFile(name: string): boolean {
  return /\.(ttml|ttml\.xml|xml)$/i.test(name);
}
