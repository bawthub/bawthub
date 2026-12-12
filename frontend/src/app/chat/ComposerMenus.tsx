import React from "react";
import SlashCommandMenu from "./SlashCommandMenu";
import SlashCommandEditor from "./SlashCommandEditor";
import RecipientMenu from "./directMessage/RecipientMenu";
import type { SlashCommand, SlashParseResult } from "@/lib/slashCommands";
import type { useSlashCommandEditor } from "./useSlashCommandEditor";
import type { DirectMessageState } from "./directMessage/useDirectMessage";

export interface ComposerMenusProps {
  slashEditor: ReturnType<typeof useSlashCommandEditor>;
  dm: DirectMessageState;
  slash: SlashParseResult;
  slashVisible: boolean;
  slashActiveIdx: number;
  setSlashActiveIdx: (idx: number) => void;
  insertSlash: (cmd: SlashCommand) => void;
}

/**
 * The one overlay above the composer, by precedence: the inline slash-command
 * editor, then the `/msg` recipient picker, then the custom slash menu.
 */
export default function ComposerMenus({
  slashEditor,
  dm,
  slash,
  slashVisible,
  slashActiveIdx,
  setSlashActiveIdx,
  insertSlash,
}: ComposerMenusProps): React.ReactElement | null {
  if (slashEditor.editing) {
    return (
      <SlashCommandEditor
        initial={slashEditor.editing.cmd}
        busy={slashEditor.busy}
        error={slashEditor.error}
        onSave={slashEditor.save}
        onDelete={slashEditor.editing.cmd ? slashEditor.deleteCmd : undefined}
        onCancel={slashEditor.close}
      />
    );
  }
  if (dm.menuVisible) {
    return (
      <RecipientMenu
        listId={dm.listId}
        options={dm.options}
        allCount={dm.allRecipients.length}
        query={dm.parsed.kind === "picking" ? dm.parsed.query : ""}
        activeIdx={dm.activeIdx}
        onHover={dm.setActiveIdx}
        onSelect={dm.choose}
        onAdd={dm.add}
        chosenCount={dm.chosen.length}
      />
    );
  }
  if (!slashVisible) return null;
  return (
    <SlashCommandMenu
      matches={slash.matches}
      query={slash.query}
      argsText={slash.argsText}
      activeIdx={Math.min(slashActiveIdx, slash.matches.length - 1)}
      onHover={setSlashActiveIdx}
      onSelect={insertSlash}
      onEdit={(cmd) => slashEditor.setEditing({ cmd })}
      onCreate={() => slashEditor.setEditing({ cmd: null })}
    />
  );
}
