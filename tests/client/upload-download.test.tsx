// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { UploadDownload } from "../../src/client/components/UploadDownload";

const item = {
  id: "one",
  sessionId: "session",
  filename: "photo.jpeg",
  type: "image/jpeg",
  size: 3,
  uploadedAt: "2026-11-02T00:00:00Z",
  path: "/tmp/photo.jpeg",
};
const href = "/api/v1/sessions/session/uploads/one/content?download=1";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([true, false])("uses native downloading with iOS standalone set to %s", (standalone) => {
  vi.stubGlobal("navigator", { userAgent: "iPhone", standalone });
  render(<UploadDownload item={item} href={href} />);
  const link = screen.getByRole("link", { name: "Download" });
  expect(link).toHaveAttribute("href", href);
  expect(link).toHaveAttribute("download", item.filename);
});
