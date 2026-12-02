"use client";

import { useRef } from "react";

type Photo = { href: string; src: string | undefined };

// Rekap per Shift: the first photo of an absen or patrol (with a count
// badge when there are more) that opens one popup with all its photos. Each photo in the popup links to the
// full-size original. Photos removed by Arsip Foto have no src.
export default function PhotoPopup({
  photos,
  title,
  report,
}: {
  photos: Photo[];
  title: string;
  report?: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const first = photos[0];
  if (!first) {
    return <span className="h-10 w-10 rounded border border-dashed border-gray-200" />;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => dialogRef.current?.showModal()}
        title={photos.length > 1 ? `Lihat ${photos.length} foto` : "Lihat foto"}
        className="relative block shrink-0"
      >
        {first.src ? (
          // eslint-disable-next-line @next/next/no-img-element -- signed storage URL
          <img
            src={first.src}
            alt={`${title} — foto 1`}
            loading="lazy"
            className="h-10 w-10 rounded border border-gray-200 object-cover hover:opacity-80"
          />
        ) : (
          <span className="flex h-10 w-10 items-center justify-center rounded border border-dashed border-gray-300 bg-gray-50 text-[9px] text-gray-400">
            arsip
          </span>
        )}
        {photos.length > 1 && (
          <span className="absolute -right-1 -top-1 rounded-full bg-gray-900 px-1 text-[9px] font-semibold leading-[14px] text-white">
            {photos.length}
          </span>
        )}
      </button>

      <dialog
        ref={dialogRef}
        // Click on the backdrop (outside the panel) closes it.
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
        className="m-auto w-[min(56rem,calc(100vw-2rem))] rounded-lg p-0 shadow-xl backdrop:bg-black/60"
      >
        <div className="flex items-center justify-between gap-3 border-b border-gray-100 px-4 py-2.5">
          <h3 className="text-sm font-medium text-gray-900">
            {title}{photos.length > 1 && ` · ${photos.length} foto`}
          </h3>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="Tutup"
            className="rounded px-2 py-1 text-lg leading-none text-gray-500 hover:bg-gray-100"
          >
            ×
          </button>
        </div>
        {report && (
          <p className="whitespace-pre-wrap px-4 pt-3 text-sm text-gray-700">{report}</p>
        )}
        <div className={`grid gap-2 p-3 ${photos.length > 1 ? "grid-cols-2 sm:grid-cols-3" : "mx-auto max-w-sm grid-cols-1"}`}>
          {photos.map((ph, i) =>
            ph.src ? (
              <a
                key={ph.href}
                href={ph.href}
                target="_blank"
                rel="noopener noreferrer"
                title="Buka ukuran penuh"
                className="group relative block"
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- signed storage URL */}
                <img
                  src={ph.src}
                  alt={`${title} — foto ${i + 1}`}
                  loading="lazy"
                  className="aspect-[3/4] w-full rounded border border-gray-200 bg-gray-50 object-cover group-hover:opacity-90"
                />
                <span className="absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 text-[11px] text-white">
                  {i + 1}
                </span>
              </a>
            ) : (
              <span
                key={ph.href}
                className="flex aspect-[3/4] w-full items-center justify-center rounded border border-dashed border-gray-300 bg-gray-50 text-xs text-gray-400"
              >
                Foto {i + 1} diarsipkan
              </span>
            )
          )}
        </div>
      </dialog>
    </>
  );
}
