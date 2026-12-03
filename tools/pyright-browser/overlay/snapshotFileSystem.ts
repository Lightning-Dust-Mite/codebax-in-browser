// Read-only Pyright `FileSystem` over in-memory text (CIB-22, ADR 0003 addendum). Copied into the pinned Pyright checkout by
// build.ts and compiled there; it replaces upstream `BrowserFileSystem` (sync XHR). It has NO imports from Pyright so the unit
// tests run without the checkout: the few Pyright values it must produce (a Uri) are injected, and its shapes are structural.
//
// Confinement: only the two roots below exist. Lookups are exact keys in maps built from the inputs, so a path outside them
// (an `extraPaths` or `stubPath` entry, `..` segments, a non-`file` scheme) is simply not there: `existsSync` is false, reads throw,
// listings are empty. There is no network, no fetch and no disk behind it. Every write method throws.
import type { Dirent } from "node:fs";

export const REPO_ROOT = "/repo";
export const TYPESHED_ROOT = "/typeshed";
export const STDLIB_ROOT = `${TYPESHED_ROOT}/stdlib`;

/** The part of Pyright's `Uri` this class reads (`getPath()` is the URI path, always `/`-separated). */
export interface UriLike {
  readonly scheme: string;
  getPath(): string;
}

/** The lookup key of a Uri: its path for `file:` URIs, and "" (which names nothing) for any other scheme. */
const pathOf = (uri: UriLike): string => (uri.scheme === "file" ? uri.getPath() : "");

class SnapshotDirent implements Dirent {
  constructor(
    readonly name: string,
    private readonly _file: boolean,
    readonly parentPath: string,
  ) {}

  /** @deprecated alias of `parentPath`, kept because `fs.Dirent` declares it. */
  get path(): string {
    return this.parentPath;
  }

  isFile(): boolean {
    return this._file;
  }

  isDirectory(): boolean {
    return !this._file;
  }

  isBlockDevice(): boolean {
    return false;
  }

  isCharacterDevice(): boolean {
    return false;
  }

  isSymbolicLink(): boolean {
    return false;
  }

  isFIFO(): boolean {
    return false;
  }

  isSocket(): boolean {
    return false;
  }
}

const encoder = new TextEncoder();

function notAllowed(): never {
  throw new Error("Operation is not allowed: the snapshot file system is read-only.");
}

export class SnapshotFileSystem<U extends UriLike> {
  private readonly _files = new Map<string, string>();
  /** Directory path -> child name -> isFile. */
  private readonly _dirs = new Map<string, Map<string, boolean>>();

  /**
   * @param repo snapshot key (relative, `/`-separated) -> text, served under `/repo`
   * @param stdlib path relative to typeshed `stdlib` (`builtins.pyi`, `VERSIONS`, ...) -> text, served under `/typeshed/stdlib`
   * @param makeUri builds a Pyright `Uri` from an absolute path (used only for `getModulePath`)
   */
  constructor(
    repo: ReadonlyMap<string, string>,
    stdlib: ReadonlyMap<string, string>,
    private readonly _makeUri: (path: string) => U,
  ) {
    for (const dir of ["/", REPO_ROOT, TYPESHED_ROOT, STDLIB_ROOT]) this._dirs.set(dir, new Map());
    this._child("/", "repo", false);
    this._child("/", "typeshed", false);
    this._child(TYPESHED_ROOT, "stdlib", false);
    for (const [key, text] of repo) this._add(REPO_ROOT, key, text);
    for (const [key, text] of stdlib) this._add(STDLIB_ROOT, key, text);
  }

  private _child(dir: string, name: string, file: boolean): void {
    this._dirs.get(dir)?.set(name, file);
  }

  private _add(root: string, key: string, text: string): void {
    const parts = key.split("/").filter((p) => p !== "");
    const name = parts.pop();
    if (name === undefined || [...parts, name].some((p) => p === "." || p === "..")) return;
    let dir = root;
    for (const part of parts) {
      const next = `${dir}/${part}`;
      if (!this._dirs.has(next)) this._dirs.set(next, new Map());
      this._child(dir, part, false);
      dir = next;
    }
    this._child(dir, name, true);
    this._files.set(`${dir}/${name}`, text);
  }

  private _text(uri: UriLike): string {
    const text = this._files.get(pathOf(uri));
    if (text === undefined) throw new Error(`${uri.scheme}:${uri.getPath()} doesn't exist`);
    return text;
  }

  existsSync(uri: UriLike): boolean {
    const p = pathOf(uri);
    return this._files.has(p) || this._dirs.has(p);
  }

  readdirEntriesSync(uri: UriLike): Dirent[] {
    const p = pathOf(uri);
    const children = this._dirs.get(p);
    if (!children) return [];
    return [...children]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, file]) => new SnapshotDirent(name, file, p));
  }

  readdirSync(uri: UriLike): string[] {
    return this.readdirEntriesSync(uri).map((e) => e.name);
  }

  readFileSync(uri: UriLike, encoding?: null): Buffer;
  readFileSync(uri: UriLike, encoding: BufferEncoding): string;
  readFileSync(uri: UriLike, encoding?: BufferEncoding | null): string | Buffer;
  readFileSync(uri: UriLike, encoding?: BufferEncoding | null): string | Buffer {
    const text = this._text(uri);
    return encoding ? Buffer.from(text, "utf8").toString(encoding) : Buffer.from(text, "utf8");
  }

  readFileRangeSync(uri: UriLike, offset: number, length: number): Buffer {
    return Buffer.from(this._text(uri), "utf8").subarray(offset, offset + length);
  }

  statSync(uri: UriLike) {
    const p = pathOf(uri);
    const text = this._files.get(p);
    if (text === undefined && !this._dirs.has(p)) throw new Error(`${uri.scheme}:${uri.getPath()} doesn't exist`);
    const file = text !== undefined;
    return {
      size: file ? encoder.encode(text).length : 0,
      mtimeMs: 0,
      ctimeMs: 0,
      isFile: () => file,
      isDirectory: () => !file,
      isBlockDevice: () => false,
      isCharacterDevice: () => false,
      isSymbolicLink: () => false,
      isFIFO: () => false,
      isSocket: () => false,
    };
  }

  realpathSync(uri: U): U {
    return uri;
  }

  realCasePath(uri: U): U {
    return uri;
  }

  getModulePath(): U {
    return this._makeUri("/");
  }

  readFile(uri: UriLike): Promise<Buffer> {
    return new Promise((resolve) => resolve(this.readFileSync(uri)));
  }

  readFileText(uri: UriLike, encoding: BufferEncoding = "utf8"): Promise<string> {
    return new Promise((resolve) => resolve(this.readFileSync(uri, encoding)));
  }

  isMappedUri(): boolean {
    return false;
  }

  getOriginalUri(uri: U): U {
    return uri;
  }

  getMappedUri(uri: U): U {
    return uri;
  }

  isInZip(): boolean {
    return false;
  }

  /** Nothing changes in a snapshot, so a watcher never fires. */
  createFileSystemWatcher(): { close(): void } {
    return { close: () => undefined };
  }

  chdir(): never {
    return notAllowed();
  }

  mkdirSync(): never {
    return notAllowed();
  }

  writeFileSync(): never {
    return notAllowed();
  }

  unlinkSync(): never {
    return notAllowed();
  }

  rmdirSync(): never {
    return notAllowed();
  }

  copyFileSync(): never {
    return notAllowed();
  }

  createReadStream(): never {
    return notAllowed();
  }

  createWriteStream(): never {
    return notAllowed();
  }

  mapDirectory(): never {
    return notAllowed();
  }
}
