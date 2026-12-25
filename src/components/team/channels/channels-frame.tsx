"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { Sheet } from "../../ui/sheet";
import { ChannelSide } from "./channel-side";

const ShowListContext = createContext<() => void>(() => {});

/** Opens the list of channels where there is no room for it at the side. */
export const useShowList = () => useContext(ShowListContext);

/** The list of channels, and beside it the one that is open. */
export function ChannelsFrame({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <ShowListContext value={() => setOpen(true)}>
      <div className="channels">
        <div className="channels-grid">
          <div className="channels-side">
            <ChannelSide />
          </div>
          {children}
        </div>
      </div>
      <Sheet open={open} onOpenChange={setOpen} side="left" title="Kanäle">
        <ChannelSide onChosen={() => setOpen(false)} />
      </Sheet>
    </ShowListContext>
  );
}
