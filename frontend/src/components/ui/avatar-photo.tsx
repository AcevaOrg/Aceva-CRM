"use client";
/**
 * The person's profile photo, drawn over the initials of an Avatar (Module 3 live). Every signed-in employee may see
 * every photo. The address carries the photo's version from the staff list, so a new photo shows everywhere as soon as
 * the list has it, and the same photo is not fetched again for a day. With no photo, or one that cannot be loaded
 * (signed out, removed), nothing is drawn and the initials stay.
 */
import * as React from "react";
import { useEmployee } from "@/hooks/use-directory";
import { apiUrl, isLive } from "@/lib/api/http";

/** GET /employees/:empId/photo?v=<photoVersion> */
export const photoSrc = (empId: string, version: string) => apiUrl(`/employees/${encodeURIComponent(empId)}/photo`, { v: version });

export function AvatarPhoto({ empId }: { empId: string }) {
  const version = useEmployee(empId)?.photoVersion;
  const [failed, setFailed] = React.useState<string | null>(null);
  if (!isLive("m3") || !version || failed === version) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a private image sent with the session cookie, loaded straight from the API
    <img
      src={photoSrc(empId, version)}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailed(version)}
      className="absolute inset-0 size-full rounded-full object-cover"
      data-testid="avatar-photo"
    />
  );
}
