import { ItemView, type ViewStateResult, WorkspaceLeaf } from "obsidian";
import { Board } from "./board";
import type CardgrovePlugin from "./main";

export const VIEW_TYPE = "cardgrove-view";

// The tab around a board: its title, and its place in the saved workspace.
export class CardgroveView extends ItemView {
  readonly board: Board;

  constructor(leaf: WorkspaceLeaf, plugin: CardgrovePlugin) {
    super(leaf);
    this.board = new Board(this.app, plugin, this.contentEl, {
      titleChanged: () => leaf.updateHeader?.(),
      stateChanged: () => this.app.workspace.requestSaveLayout(),
    });
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return this.board?.getDisplayText() ?? "Cardgrove"; }
  getIcon() { return "cardgrove"; }

  async onOpen() {
    this.addChild(this.board);
    this.scope = this.board.scope;
  }

  getState(): Record<string, unknown> { return { ...super.getState(), ...this.board.state() }; }

  async setState(state: unknown, result: ViewStateResult) {
    this.board.restore(state);
    await super.setState(state, result);
  }
}
