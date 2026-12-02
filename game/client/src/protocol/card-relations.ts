import type { CardId } from "./schema";
import { ViewSchema } from "./schema";
import type { View } from "./decode";

/** The structural parts of a wire schema that can contain a branded reference. */
interface Shape {
  readonly type: string;
  readonly entries?: Readonly<Record<string, Shape>>;
  readonly item?: Shape;
  readonly wrapped?: Shape;
  readonly options?: readonly unknown[];
  readonly pipe?: readonly { readonly type: string; readonly name?: string }[];
}

/** Index full relation records by their branded references and by each reference's role in the record. */
export function viewCardRelations(view: View): ReadonlyMap<CardId, readonly string[]> {
  const keys = new Map<CardId, string[]>();
  const sources = new Map<number, CardId | undefined>(view.stack.map((item) => [item.id, item.source?.id]));
  const refs = (shape: Shape, value: unknown, path: string, add: (id: CardId, role: string) => void): void => {
    if (value == null) return;
    if (typeof value === "number") {
      const brand = shape.pipe?.find((part) => part.type === "brand")?.name;
      const id = brand === "CardId" ? value as CardId : brand === "StackId" ? sources.get(value) : undefined;
      if (id !== undefined) add(id, path);
    }
    if (shape.wrapped) refs(shape.wrapped, value, path, add);
    if (shape.type === "union") for (const option of shape.options as readonly Shape[]) refs(option, value, path, add);
    if (shape.item && Array.isArray(value)) {
      const item = shape.item;
      value.forEach((v, i) => refs(item, v, `${path}.${i}`, add));
    } else if (shape.entries && typeof value === "object") {
      const object = value as Record<string, unknown>;
      for (const [key, child] of Object.entries(shape.entries)) refs(child, object[key], `${path}.${key}`, add);
    }
  };
  const recordRefs = (shape: Shape, value: unknown, path: string, record: unknown): void => {
    const serialized = JSON.stringify(record);
    refs(shape, value, path, (id, role) => {
      const list = keys.get(id) ?? [];
      list.push(`${role}:${serialized}`);
      keys.set(id, list);
    });
  };
  const index = (shape: Shape, value: unknown, path: string, record: unknown = value): void => {
    if (value == null) return;
    if (shape.wrapped) return index(shape.wrapped, value, path, record);
    if (shape.item && Array.isArray(value)) {
      const item = shape.item;
      for (const row of value) recordRefs(item, row, path, row);
    } else if (shape.entries && typeof value === "object") {
      const object = value as Record<string, unknown>;
      for (const [key, child] of Object.entries(shape.entries)) index(child, object[key], `${path}.${key}`, value);
    } else recordRefs(shape, value, path, record);
  };
  // Players own zone contents, indexed by the model. The historical log does not describe current relations.
  for (const [key, shape] of Object.entries(ViewSchema.entries))
    if (key !== "players" && key !== "log") index(shape, view[key as keyof View], key);
  return keys;
}
