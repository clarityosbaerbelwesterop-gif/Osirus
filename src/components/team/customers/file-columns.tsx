import { useId } from "react";
import {
  COLUMN_LABEL,
  FILE_FIELDS,
  valueOf,
  type FileField,
} from "@/lib/teams/customer-columns";
import type { CustomerFile } from "@/lib/teams/customer-file";

const OF_CONTACT = FILE_FIELDS.indexOf("contact");
const GROUPS = [
  { label: "Kunde", fields: FILE_FIELDS.slice(0, OF_CONTACT) },
  { label: "Kontakt", fields: FILE_FIELDS.slice(OF_CONTACT) },
];

/** What each column of the file is; those without any content are left out. */
export function FileColumns({
  file,
  columns,
  disabled,
  onChange,
}: {
  file: CustomerFile;
  columns: readonly (FileField | null)[];
  disabled: boolean;
  onChange: (columns: (FileField | null)[]) => void;
}) {
  return (
    <ul className="file-columns">
      {file.header.map((header, column) => {
        const example = file.rows
          .map((row) => valueOf(row.cells[column]))
          .find(Boolean);
        return example ? (
          <Column
            key={column}
            name={header || `Spalte ${column + 1}`}
            example={example}
            field={columns[column] ?? null}
            disabled={disabled}
            onChange={(field) =>
              onChange(columns.map((one, at) => (at === column ? field : one)))
            }
          />
        ) : null;
      })}
    </ul>
  );
}

function Column({
  name,
  example,
  field,
  disabled,
  onChange,
}: {
  name: string;
  example: string;
  field: FileField | null;
  disabled: boolean;
  onChange: (field: FileField | null) => void;
}) {
  const id = useId();
  return (
    <li>
      <div>
        <label htmlFor={id}>{name}</label>
        <span id={`${id}-example`} className="subtle">
          {example}
        </span>
      </div>
      <select
        id={id}
        aria-describedby={`${id}-example`}
        className="select"
        value={field ?? ""}
        disabled={disabled}
        onChange={(event) =>
          onChange(
            FILE_FIELDS.find((one) => one === event.target.value) ?? null,
          )
        }
      >
        <option value="">Nicht übernehmen</option>
        {GROUPS.map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.fields.map((one) => (
              <option key={one} value={one}>
                {one === "contact"
                  ? "Kontakt (ganzer Name)"
                  : COLUMN_LABEL[one]}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </li>
  );
}
