import { createContext, useContext } from 'react';

/** Shows a line of a file in VS Code. */
export type OpenInEditor = (file: string, line: number) => void;
export const EditorContext = createContext<OpenInEditor>(() => {});
export const useEditor = () => useContext(EditorContext);
