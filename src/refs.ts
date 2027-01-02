import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJson } from "./session.ts";
import type { AxNode, Snapshot } from "./touch.ts";

/** What the last command showed, and the number of the next new ref. */
export type Refs = { next: number; nodes: AxNode[] };

const name = ({ role, label, id }: AxNode) => (label || id ? JSON.stringify([role, label, id]) : "");
const place = (node: AxNode) =>
  JSON.stringify([
    name(node),
    node.frame && [node.frame.x, node.frame.y, node.frame.w, node.frame.h].map(Math.round),
  ]);

function groups(nodes: readonly AxNode[], key: (node: AxNode) => string) {
  const found = new Map<string, AxNode[]>();
  for (const node of nodes) found.set(key(node), [...(found.get(key(node)) ?? []), node]);
  return found;
}

/**
 * Gives each element the ref it had before. An element that moved keeps its ref only when no other
 * one has its name: with two "Delete" buttons, a guess could make a tap delete the wrong thing.
 */
export function assignRefs(last: Refs, nodes: readonly AxNode[]): Refs {
  let next = last.next;
  const refs = new Map<AxNode, string>();
  const samePlace = groups(last.nodes, place);
  for (const node of nodes) {
    const ref = samePlace.get(place(node))?.shift()?.ref;
    if (ref) refs.set(node, ref);
  }
  const before = groups(last.nodes, name);
  const now = groups(nodes, name);
  const result = nodes.map((node) => {
    const key = name(node);
    const only = key && before.get(key)?.length === 1 && now.get(key)?.length === 1;
    const ref = refs.get(node) ?? (only ? before.get(key)![0]!.ref : `@e${next++}`);
    return { ...node, ref };
  });
  return { next, nodes: result };
}

/** Numbers the elements of `snapshot`, and remembers them for the next command on this lane. */
export function withRefs(directory: string, snapshot: Snapshot): Snapshot {
  const file = join(directory, "refs.json");
  const last: Refs = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Refs)
    : { next: 1, nodes: [] };
  const refs = assignRefs(last, snapshot.nodes);
  writeJson(file, refs);
  return { ...snapshot, nodes: refs.nodes };
}
