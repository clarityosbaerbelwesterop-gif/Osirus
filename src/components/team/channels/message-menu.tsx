"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Menu } from "@base-ui/react/menu";
import { MessageSquareReply, PencilLine, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { canManage } from "@/lib/teams/types";
import { Button } from "../../ui/button";
import { usePeople } from "./hub";
import { messageId, type MessageMenuHandle, type Placed } from "./message";

/** What can be done with a message: one menu for all that are on the page. */
export function MessageMenu({
  menu,
  writable,
  onThread,
  onEdit,
  onDelete,
}: {
  menu: MessageMenuHandle;
  writable: boolean;
  onThread: (id: string) => void;
  onEdit: (at: Placed) => void;
  onDelete: (at: Placed) => void;
}) {
  const { me } = usePeople();
  return (
    <Menu.Root handle={menu}>
      {({ payload: at }) => {
        if (!at) return null;
        const { message, inThread } = at;
        const mine = message.authorId === me.userId;
        return (
          <Menu.Portal>
            <Menu.Positioner
              className="menu-positioner"
              sideOffset={4}
              align="end"
            >
              <Menu.Popup className="menu channel-menu">
                {inThread ? null : (
                  <Item
                    icon={<MessageSquareReply size={16} aria-hidden="true" />}
                    onClick={() => onThread(message.id)}
                  >
                    {writable ? "Im Faden antworten" : "Faden öffnen"}
                  </Item>
                )}
                {writable && mine && !message.answer ? (
                  <Item
                    icon={<PencilLine size={16} aria-hidden="true" />}
                    onClick={() => onEdit(at)}
                  >
                    Bearbeiten
                  </Item>
                ) : null}
                {mine || canManage(me.role) ? (
                  <Item
                    danger
                    icon={<Trash2 size={16} aria-hidden="true" />}
                    onClick={() => onDelete(at)}
                  >
                    Löschen
                  </Item>
                ) : null}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        );
      }}
    </Menu.Root>
  );
}

function Item({
  icon,
  danger,
  onClick,
  children,
}: {
  icon: ReactNode;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Menu.Item
      className={danger ? "menu-item tone-danger" : "menu-item"}
      onClick={onClick}
    >
      {icon}
      <span>{children}</span>
    </Menu.Item>
  );
}

/** Asks before a message goes for good. */
export function DeleteMessage({
  at,
  onDelete,
  onClose,
}: {
  at: Placed | null;
  /** The sentence says why it did not work. */
  onDelete: (id: string) => Promise<string | null>;
  onClose: () => void;
}) {
  // While the dialog closes it still shows what it was about.
  const [last, setLast] = useState(at);
  if (at && at !== last) setLast(at);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { me } = usePeople();
  const message = last?.message;
  const mine = message?.authorId === me.userId && !message.answer;

  const remove = async () => {
    if (!message) return;
    setBusy(true);
    const refused = await onDelete(message.id);
    setBusy(false);
    setError(refused);
    if (!refused) onClose();
  };
  return (
    <AlertDialog.Root
      open={at !== null}
      onOpenChange={(open) => {
        setError(null);
        if (!open) onClose();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="overlay" />
        <AlertDialog.Popup
          className="dialog channel-dialog"
          // Its button is gone with the text: the focus stays at its place.
          finalFocus={() =>
            (last &&
              document.getElementById(
                messageId(last.message.id, last.inThread),
              )) ??
            true
          }
        >
          <AlertDialog.Title className="dialog-title">
            Nachricht löschen?
          </AlertDialog.Title>
          <AlertDialog.Description className="dialog-description">
            {mine
              ? "Der Text ist dann für alle weg. An seiner Stelle steht „Nachricht gelöscht“; Antworten im Faden bleiben."
              : "Der Text ist dann für alle weg, auch für die Person, die ihn geschrieben hat. An seiner Stelle steht „Nachricht gelöscht“; Antworten im Faden bleiben."}
          </AlertDialog.Description>
          {error ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="dialog-actions">
            <AlertDialog.Close className="btn btn-secondary" disabled={busy}>
              Abbrechen
            </AlertDialog.Close>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => void remove()}
            >
              Löschen
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
