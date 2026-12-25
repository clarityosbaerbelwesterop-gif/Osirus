"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Menu } from "@base-ui/react/menu";
import {
  ListPlus,
  MessageSquareReply,
  PencilLine,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { Button } from "../../ui/button";
import { usePeople } from "./hub";
import { messageId, type MessageMenuHandle, type Placed } from "./message";
import { offersFor, type May, type Offer } from "./offers";

const ITEM: Record<Offer, { icon: LucideIcon; label: string }> = {
  thread: { icon: MessageSquareReply, label: "Im Faden antworten" },
  task: { icon: ListPlus, label: "Aufgabe daraus machen" },
  edit: { icon: PencilLine, label: "Bearbeiten" },
  remove: { icon: Trash2, label: "Löschen" },
};

/** What can be done with a message: one menu for all that are on the page. */
export function MessageMenu({
  menu,
  may,
  onPick,
}: {
  menu: MessageMenuHandle;
  may: May;
  onPick: (offer: Offer, at: Placed) => void;
}) {
  const { me } = usePeople();
  return (
    <Menu.Root handle={menu}>
      {({ payload: at }) =>
        at ? (
          <Menu.Portal>
            <Menu.Positioner
              className="menu-positioner"
              sideOffset={4}
              align="end"
            >
              <Menu.Popup className="menu channel-menu">
                {offersFor(at.message, at.inThread, me, may).map((offer) => {
                  const { icon: Icon, label } = ITEM[offer];
                  return (
                    <Menu.Item
                      key={offer}
                      className={
                        offer === "remove"
                          ? "menu-item tone-danger"
                          : "menu-item"
                      }
                      onClick={() => onPick(offer, at)}
                    >
                      <Icon size={16} aria-hidden="true" />
                      <span>
                        {offer === "thread" && !may.write
                          ? "Faden öffnen"
                          : label}
                      </span>
                    </Menu.Item>
                  );
                })}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        ) : null
      }
    </Menu.Root>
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
            {message?.task
              ? " Die Aufgabe daraus bleibt auch, mit ihrem Titel und ihrer Beschreibung."
              : null}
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
