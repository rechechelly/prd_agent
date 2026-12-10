import React, { useState } from "react";
import { Excalidraw, useHandleLibrary } from "@excalidraw/excalidraw";
import icons from "./assets/awesome-icons.excalidrawlib";
import { ownerPath } from "./navigation";

// Version 1 libraries group elements into arrays without stable library item IDs.
const builtInItems = icons.library.map(elements => ({
  id: "awesome-icons-" + elements[0].id,
  name: elements.find(element => element.type === "text")?.text.replace(/\s+/g, " "),
  status: "published",
  elements,
}));

export function EditableBoard({ excalidrawAPI, ...props }) {
  const [api, setApi] = useState(null);
  const key = "xuye.boardLibrary:" + (ownerPath || "local");
  useHandleLibrary({
    excalidrawAPI: api,
    adapter: {
      load() {
        const saved = localStorage.getItem(key);
        return saved ? JSON.parse(saved) : { libraryItems: builtInItems };
      },
      save(data) { localStorage.setItem(key, JSON.stringify(data)); },
    },
  });
  return React.createElement(Excalidraw, {
    ...props,
    excalidrawAPI: value => {
      excalidrawAPI(value);
      setApi(value);
    },
  });
}
