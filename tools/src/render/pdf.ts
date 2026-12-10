// Converts documents with LibreOffice: a .docx to a PDF beside it, and older formats to text.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** LibreOffice binaries to try, in order: $SOFFICE, the distribution's own, then PATH. */
export function sofficeCandidates(): string[] {
  return [process.env.SOFFICE, "/usr/bin/soffice", "/usr/lib/libreoffice/program/soffice",
    "/Applications/LibreOffice.app/Contents/MacOS/soffice", "soffice", "libreoffice"]
    .filter((x): x is string => Boolean(x));
}

/**
 * Converts `file` into `outDir` and returns what `result` finds there, or null when no LibreOffice could. Each
 * conversion gets a user profile of its own: LibreOffice runs once per profile, so on the shared one a conversion fails
 * while another worker's, or the person's own window, is using it.
 */
export function convertWithOffice<T>(file: string, format: string, outDir: string, result: () => T | null): T | null {
  const profile = mkdtempSync(join(tmpdir(), "factloom-office-"));
  try {
    for (const bin of sofficeCandidates()) {
      if (bin.startsWith("/") && !existsSync(bin)) continue;
      const r = spawnSync(bin, [`-env:UserInstallation=${pathToFileURL(profile).href}`, "--headless", "--convert-to", format, "--outdir", outDir, file], { stdio: "ignore", timeout: 120_000 });
      const made = r.status === 0 ? result() : null;
      if (made !== null) return made;
    }
    return null;
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

/**
 * Returns the PDF path, or null when no working LibreOffice binary exists (the .docx is still
 * usable on its own). The distribution's own binaries are tried before PATH, because sandbox
 * wrappers placed earlier on PATH (such as firejail's) can be unable to read files in the temp
 * directory.
 */
export function toPdf(docxPath: string): string | null {
  const pdf = docxPath.replace(/\.docx$/i, ".pdf");
  return convertWithOffice(docxPath, "pdf", dirname(docxPath), () => (existsSync(pdf) && statSync(pdf).mtimeMs >= statSync(docxPath).mtimeMs ? pdf : null));
}
