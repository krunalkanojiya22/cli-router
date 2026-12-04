import YAML from "yaml";
import { adminApi, type SaveResult } from "./api";

/** Edit router.yaml text in place (comments and ordering preserved), then save through the validating API. */
export function patchYaml(raw: string, fn: (doc: YAML.Document) => void): string {
  const doc = YAML.parseDocument(raw);
  fn(doc);
  return doc.toString();
}
export async function patchConfig(raw: string, fn: (doc: YAML.Document) => void): Promise<SaveResult> {
  return adminApi.saveConfig(patchYaml(raw, fn));
}
