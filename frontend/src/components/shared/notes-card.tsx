"use client";
import * as React from "react";
import { toast } from "sonner";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NotesField } from "./notes-field";

/**
 * The notes of a record, shown as text. People who may change it get an "Edit" button that turns the text into a box with
 * Save and Cancel. `onSave` gets the trimmed text (blank clears the note) and may throw: the message is shown and the box stays.
 */
export function NotesCard({
  title = "Notes",
  value,
  canEdit,
  onSave,
  placeholder,
  hint,
  emptyText = "No notes yet.",
}: {
  title?: string;
  value?: string | null;
  canEdit: boolean;
  onSave: (notes: string) => Promise<unknown>;
  /** An example for the empty box, for instance "For example: Pays on the 10th of every month." */
  placeholder: string;
  hint?: string;
  emptyText?: string;
}) {
  const [editing, setEditing] = React.useState(false);
  const [text, setText] = React.useState(value ?? "");
  const [saving, setSaving] = React.useState(false);

  const start = () => {
    setText(value ?? "");
    setEditing(true);
  };
  const save = async () => {
    setSaving(true);
    try {
      await onSave(text.trim());
      setEditing(false);
      toast.success(text.trim() ? "Note saved" : "Note removed");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save the note.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {canEdit && !editing && (
          <Button size="sm" variant="outline" onClick={start}>
            <Pencil /> {value ? "Edit" : "Add a note"}
          </Button>
        )}
      </CardHeader>
      <CardContent className="grid gap-3">
        {editing ? (
          <>
            <NotesField id={`notes-${title.toLowerCase().replace(/\W+/g, "-")}`} label="" value={text} onChange={setText} placeholder={placeholder} hint={hint ?? "Anyone who can open this record can read it."} />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setEditing(false)} disabled={saving}>
                Cancel
              </Button>
              <Button size="sm" onClick={() => void save()} loading={saving}>
                Save note
              </Button>
            </div>
          </>
        ) : value ? (
          <p className="whitespace-pre-wrap break-words text-[13px]">{value}</p>
        ) : (
          <p className="text-[13px] text-muted-foreground">{emptyText}</p>
        )}
      </CardContent>
    </Card>
  );
}
