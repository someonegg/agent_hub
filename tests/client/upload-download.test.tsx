// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

it("fetches the attachment and clicks a Blob download in iOS standalone mode", async () => {
  vi.stubGlobal("navigator", { userAgent: "iPhone", standalone: true });
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("image bytes"));
  const createObjectURL = vi.fn(() => "blob:attachment");
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = vi.fn();
    },
  );
  const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    expect(this.getAttribute("href")).toBe("blob:attachment");
    expect(this.download).toBe(item.filename);
  });
  render(<UploadDownload item={item} href={href} />);
  const link = screen.getByRole("link", { name: "Download" });
  expect(link).toHaveAttribute("href", href);
  expect(link).not.toHaveAttribute("download");
  expect(fireEvent.click(link)).toBe(false);

  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledWith(href, { credentials: "same-origin" });
  expect(createObjectURL).toHaveBeenCalledOnce();
  expect(alert).not.toHaveBeenCalled();
});

it("retains native downloading outside iOS standalone mode", () => {
  render(<UploadDownload item={item} href={href} />);
  expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute("href", href);
  expect(screen.getByRole("link")).toHaveAttribute("download", item.filename);
});
