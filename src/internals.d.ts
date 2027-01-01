// What Cardgrove uses of Obsidian that its types leave out. Any of it can be missing: then that one thing falls away, and the rest works as before.
import "obsidian";

declare module "obsidian" {
  interface App {
    plugins?: { plugins?: Record<string, { settings?: { classFilesPath?: string; fileClassAlias?: string } } | undefined> };
    dragManager?: { draggable?: { file?: TAbstractFile; files?: TAbstractFile[] } | null; setAction?(text: string): void };
  }
  interface MenuItem { dom?: HTMLElement }
  interface WorkspaceLeaf { updateHeader?(): void }
  interface Component { _loaded?: boolean }
  interface Plugin { _lastDataModifiedTime?: number } // the date of data.json when this plugin last read or wrote it
}
