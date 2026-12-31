import React from "react";
import SlashCommandMenu from "./SlashCommandMenu";
import SlashCommandEditor from "./SlashCommandEditor";
import RecipientMenu from "./directMessage/RecipientMenu";
import type { useComposerSlash } from "./useComposerSlash";
import type { DirectMessageState } from "./directMessage/useDirectMessage";

export interface ComposerMenusProps {
  slashMenu: ReturnType<typeof useComposerSlash>;
  dm: DirectMessageState;
}

/**
 * The one overlay above the composer, by precedence: the inline slash-command
 * editor, then the `/msg` recipient picker, then the custom slash menu.
 */
export default function ComposerMenus({ slashMenu, dm }: ComposerMenusProps): React.ReactElement | null {
  const { slash, editor: slashEditor } = slashMenu;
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
  if (!slashMenu.visible) return null;
  return (
    <SlashCommandMenu
      rows={slashMenu.rows}
      query={slashMenu.choosing ? slash.argsText.trim() : slash.query}
      argsText={slash.argsText}
      activeIdx={slashMenu.activeIdx}
      onHover={slashMenu.setActiveIdx}
      onSelect={slashMenu.insertSlash}
      onEdit={(cmd) => slashEditor.setEditing({ cmd })}
      onCreate={() => slashEditor.setEditing({ cmd: null })}
    />
  );
}
