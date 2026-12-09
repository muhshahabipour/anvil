// The only bridge between the sandboxed renderer and the main process. Exposes exactly the UI's Bridge interface.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("anvil", {
  send: (line: string) => ipcRenderer.send("rpc", line),
  onLine: (cb: (line: string) => void) => {
    ipcRenderer.on("rpc", (_e, line: string) => cb(line));
  },
  pickFolder: (): Promise<string | undefined> => ipcRenderer.invoke("pick-folder"),
  setSecret: (name: string, value: string): Promise<void> => ipcRenderer.invoke("set-secret", name, value),
  openFile: (path: string, line?: number): Promise<boolean> => ipcRenderer.invoke("open-file", path, line),
});
