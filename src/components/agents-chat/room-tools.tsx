"use client";

import { Menu } from "@base-ui/react/menu";
import { Ellipsis, type LucideIcon } from "lucide-react";

type Tool = {
  label: string;
  icon: LucideIcon;
  /** Set for a tool that stays open beside the chat. */
  expanded?: boolean;
  open: () => void;
};

/**
 * What belongs to a bot besides the chat: a button each, and one menu on a
 * phone (bot-room.css shows one or the other).
 */
export function RoomTools(props: { name: string; tools: Tool[] }) {
  return (
    <>
      {props.tools.map((tool) => (
        <button
          key={tool.label}
          type="button"
          className="btn btn-secondary btn-sm room-action room-tool"
          aria-label={tool.label}
          {...(tool.expanded === undefined
            ? { "aria-haspopup": "dialog" as const }
            : { "aria-expanded": tool.expanded })}
          onClick={tool.open}
        >
          <tool.icon size={16} aria-hidden="true" />
          <span>{tool.label}</span>
        </button>
      ))}
      <Menu.Root>
        <Menu.Trigger
          className="btn btn-secondary btn-sm room-action room-more"
          aria-label={`Mehr zu ${props.name}`}
        >
          <Ellipsis size={18} aria-hidden="true" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner
            sideOffset={6}
            align="end"
            className="menu-positioner"
          >
            <Menu.Popup className="menu room-menu">
              {props.tools.map((tool) => (
                <Menu.Item
                  key={tool.label}
                  className="menu-item"
                  onClick={tool.open}
                >
                  <tool.icon size={16} aria-hidden="true" />
                  <span>{tool.label}</span>
                </Menu.Item>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </>
  );
}
