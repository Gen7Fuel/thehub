import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { InvoicePhotos } from "../invoicePhotos";
import { invoiceUploadService, type InvoicePage } from "@/api/invoice-upload/invoice-upload.service";

const { postPhoto, photoStatus } = vi.hoisted(() => ({
  postPhoto: vi.fn(),
  photoStatus: vi.fn(),
}));

vi.mock("@/api/invoice-upload/invoice-upload.api", () => ({
  invoiceUploadApi: { postPhoto, photoStatus },
}));

const originalPages = [
  { name: "first.png", preview: "/cdn/download/first.png" },
  { name: "second.png", preview: "/cdn/download/second.png" },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("reviews a replacement before uploading and keeps unaffected invoice pages in order", async () => {
  vi.stubGlobal("URL", Object.assign(class extends URL {}, {
    createObjectURL: () => "blob:test-photo",
    revokeObjectURL: vi.fn(),
  }));
  postPhoto
    .mockResolvedValueOnce({ quality: "retake", score: 599 })
    .mockResolvedValueOnce({ quality: "warning", score: 600, checkToken: "checked" })
    .mockResolvedValueOnce({ uploadId: "replacement" })
    .mockResolvedValueOnce({ quality: "clear", score: 2000, checkToken: "clear" });
  photoStatus.mockResolvedValueOnce({ status: "ready", name: "cdn-replacement.png", score: 600 });

  let pages: InvoicePage[] = originalPages;
  function EditPhotos() {
    const [images, setImages] = useState<InvoicePage[]>(originalPages);
    pages = images;
    return <InvoicePhotos mode="edit" invoiceImages={images} setInvoiceImages={setImages} isSubmitting={false} />;
  }

  const { container } = render(<EditPhotos />);
  const input = container.querySelector('input[type="file"]')!;
  fireEvent.click(screen.getByAltText("Page snapshot count entry 1"));
  expect(screen.getByRole("heading", { name: "Invoice photos" })).toBeTruthy();
  expect(screen.getByText("Page 1 of 2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByAltText("Invoice page 2").getAttribute("src")).toBe("/cdn/download/second.png");
  fireEvent.click(screen.getByRole("button", { name: "Prev" }));
  fireEvent.click(screen.getByRole("button", { name: "Retake" }));
  fireEvent.change(input, { target: { files: [new File(["blur"], "blur.jpg")] } });

  expect(await screen.findByText("Retake required")).toBeTruthy();
  expect(screen.queryByText(/Laplacian score/)).toBeNull();
  expect(screen.queryByRole("button", { name: /Keep Photo|Use this image/ })).toBeNull();
  expect(postPhoto).toHaveBeenCalledTimes(1);
  expect(pages).toEqual(originalPages);

  fireEvent.click(screen.getByRole("button", { name: "Retake" }));
  const replacement = new File(["valid"], "replacement.jpg");
  fireEvent.change(input, { target: { files: [replacement] } });
  expect(await screen.findByText("Photo may be blurry")).toBeTruthy();
  expect(screen.queryByText(/Laplacian score/)).toBeNull();
  expect(postPhoto).toHaveBeenCalledTimes(2);

  fireEvent.click(screen.getByRole("button", { name: "Use this image" }));
  await waitFor(() => expect(pages[0]).toMatchObject({ uploadId: "replacement" }));
  expect(postPhoto).toHaveBeenLastCalledWith(
    "photos",
    replacement,
    expect.objectContaining({ permission: "uploadInvoice.list" }),
    "checked",
  );
  expect(await invoiceUploadService.resolvePhotos(pages, "edit")).toEqual([
    { uploadId: "replacement", name: "cdn-replacement.png" },
    "second.png",
  ]);
  expect(photoStatus).toHaveBeenCalledWith("replacement", expect.objectContaining({ permission: "uploadInvoice.list" }));

  fireEvent.change(input, { target: { files: [new File(["clear"], "clear.jpg")] } });
  expect(await screen.findByText("Photo looks good")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Keep Photo" })).toBeTruthy();
  expect(postPhoto).toHaveBeenCalledTimes(4);
});
