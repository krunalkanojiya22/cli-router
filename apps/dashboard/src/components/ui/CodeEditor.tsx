import CodeMirror from "@uiw/react-codemirror";
import { yaml } from "@codemirror/lang-yaml";
import { EditorView } from "@codemirror/view";
import { useThemeMode } from "@/components/application/theme/theme-toggle";

export default function CodeEditor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const dark = useThemeMode() === "dark";
  return (
    <div className="overflow-hidden rounded-2xl border border-border-button-default" role="group" aria-label="router.yaml editor">
      <CodeMirror value={value} onChange={onChange} extensions={[yaml(), EditorView.lineWrapping]} theme={dark ? "dark" : "light"} height="520px" basicSetup={{ lineNumbers: true, foldGutter: false }} />
    </div>
  );
}
