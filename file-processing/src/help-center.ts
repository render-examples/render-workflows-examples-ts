import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { task, type TaskContext } from "@renderinc/sdk/workflows";
import { CsvError, parse } from "csv-parse/sync";

const contentDir = fileURLToPath(new URL("../help_content/", import.meta.url));

interface HelpDocument {
  title: string;
  body: string;
  source: string;
}

type FileResult = { documents: HelpDocument[] } | { file: string; error: string };
class InputError extends Error {}

function document(title: unknown, body: unknown, source: string): HelpDocument {
  if (typeof title !== "string" || !title.trim() || typeof body !== "string" || !body.trim()) {
    throw new InputError(`${source} needs a nonempty title and body`);
  }
  return { title: title.trim(), body: body.trim(), source };
}

function parseDocuments(name: string, text: string): HelpDocument[] {
  switch (extname(name).toLowerCase()) {
    case ".csv": {
      const [header, ...rows]: string[][] = parse(text, { skip_empty_lines: true });
      if (header?.length !== 2 || header[0] !== "question" || header[1] !== "answer") {
        throw new InputError("Expected the CSV header question,answer");
      }
      return rows.map(([question, answer], i) => document(question, answer, `${name}#row=${i + 2}`));
    }
    case ".json": {
      const articles: unknown = JSON.parse(text);
      if (!Array.isArray(articles)) throw new InputError("Expected a JSON array of articles");
      return articles.map((article, i) => {
        if (!article || typeof article !== "object" || Array.isArray(article)) {
          throw new InputError(`Expected an article object at index ${i}`);
        }
        return document(article.title, article.content, `${name}#/${i}`);
      });
    }
    case ".txt": {
      const [title, ...lines] = text.split(/\r?\n/);
      return [document(title, lines.join("\n"), name)];
    }
    default:
      throw new InputError("Expected a .csv, .json, or .txt file");
  }
}

const importHelpFile = task(
  { name: "importHelpFile" },
  async function importHelpFile(_ctx: TaskContext, name: string): Promise<FileResult> {
    try {
      if (typeof name !== "string" || !name || basename(name) !== name || name === "." || name === "..") {
        throw new InputError("Expected a filename in help_content");
      }
      const text = await readFile(join(contentDir, name), "utf8");
      return { documents: parseDocuments(name, text.replace(/^\uFEFF/, "")) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { file: name, error: "File not found" };
      if (error instanceof InputError || error instanceof CsvError || error instanceof SyntaxError) {
        return { file: name, error: error.message };
      }
      throw error;
    }
  },
);

task(
  { name: "importHelpCenter" },
  async function importHelpCenter(ctx: TaskContext, ...names: string[]) {
    const files = await Promise.all(names.map((name) => ctx.run(importHelpFile, name)));
    const documents = files.flatMap((file) => "documents" in file ? file.documents : []);
    const errors = files.filter((file) => "error" in file);
    return {
      files_submitted: names.length,
      files_imported: names.length - errors.length,
      documents_imported: documents.length,
      documents,
      errors,
    };
  },
);
