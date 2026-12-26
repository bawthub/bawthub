import { useId } from "react";
import { Input, Textarea } from "@/lib/ui";
import {
  displayValue, enumOptions, supportsField,
  type ParameterDraft, type ParameterFieldSchema, type ParameterSchema,
} from "./jobConfigurationDraft";

export const fieldClasses = "min-h-11 text-reading disabled:cursor-not-allowed disabled:opacity-50";
const selectClasses = `${fieldClasses} w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-0)] px-3 text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]`;

export function SchemaField({
  name, schema, value, error, required, disabled, onChange, onBlur,
}: {
  name: string;
  schema: ParameterFieldSchema;
  value: string;
  error?: string;
  required?: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  const id = useId();
  const options = enumOptions(schema);
  const optionLabel = (raw: unknown) => options?.find((option) => option.value === raw)?.label ?? displayValue(raw);
  const common = {
    id, name, disabled, value, onBlur,
    "aria-invalid": !!error,
    "aria-required": required,
    "aria-describedby": `${id}-help${error ? ` ${id}-error` : ""}`,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => onChange(event.target.value),
  };
  return (
    <div className="min-w-0 space-y-2">
      <label htmlFor={id} className="block text-body font-medium text-[var(--text-primary)]">
        {schema.title || name}{required ? " *" : ""}
      </label>
      {!supportsField(schema) ? (
        <p id={id} className="break-words text-body text-[var(--text-secondary)]">
          Read-only: this schema type is not supported by this editor. Value: {value || "Not set"}. It will be preserved, not sent on save.
        </p>
      ) : options ? (
        <select {...common} className={selectClasses}>
          {options.some((option) => option.value === value) ? null : <option value="" disabled>Choose a value</option>}
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      ) : schema.type === "boolean" ? (
        <select {...common} className={selectClasses}>
          <option value="" disabled>Choose a value</option>
          <option value="true">True</option>
          <option value="false">False</option>
        </select>
      ) : schema.type === "array" ? (
        <Textarea {...common} error={!!error} rows={3} className={fieldClasses} spellCheck={false} />
      ) : (
        <Input {...common} error={!!error} className={fieldClasses}
          type={schema.type === "integer" || schema.type === "number" ? "number" : "text"}
          min={schema.minimum} max={schema.maximum} step={schema.type === "integer" ? 1 : "any"}
        />
      )}
      <div id={`${id}-help`} className="space-y-1 break-words text-body text-[var(--text-secondary)]">
        {schema.description ? <p>{schema.description}</p> : null}
        {schema.default !== undefined ? <p>Default: <code>{optionLabel(schema.default)}</code></p> : null}
        {schema.minimum !== undefined || schema.maximum !== undefined ? (
          <p>{schema.minimum !== undefined ? `Minimum: ${schema.minimum}. ` : ""}{schema.maximum !== undefined ? `Maximum: ${schema.maximum}.` : ""}</p>
        ) : null}
        {schema.enum && !options ? <p>Allowed values: {schema.enum.map(displayValue).join(", ")}</p> : null}
        {schema.type === "array" ? <p>JSON array of strings, for example ["bot-id"]. Use [] for none.</p> : null}
      </div>
      {error ? <p id={`${id}-error`} className="text-body text-red-200" role="alert">{error}</p> : null}
    </div>
  );
}

/** Schema-only form: no job-specific keys or persistence assumptions. */
export default function SchemaParametersEditor({ schema, values, errors, disabled, onChange, onBlur }: {
  schema: ParameterSchema;
  values: ParameterDraft;
  errors: Record<string, string>;
  disabled?: boolean;
  onChange: (key: string, value: string) => void;
  onBlur: (key: string) => void;
}) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-5 sm:grid-cols-2">
      {Object.entries(schema.properties ?? {}).map(([key, field]) => (
        <SchemaField key={key} name={`parameters.${key}`} schema={field} value={values[key] ?? ""}
          error={errors[`parameters.${key}`]} required={schema.required?.includes(key)} disabled={disabled}
          onChange={(value) => onChange(key, value)} onBlur={() => onBlur(key)} />
      ))}
    </div>
  );
}

export function ParameterValues({ values }: { values: Record<string, unknown> }) {
  return (
    <dl className="grid min-w-0 grid-cols-1 gap-2 text-body sm:grid-cols-2">
      {Object.entries(values).map(([key, value]) => (
        <div key={key} className="min-w-0 rounded-lg bg-[var(--surface-0)] p-3">
          <dt className="break-words text-[var(--text-secondary)]">{key}</dt>
          <dd className="mt-1 whitespace-pre-wrap break-words font-mono text-[var(--text-primary)]">{displayValue(value)}</dd>
        </div>
      ))}
      {Object.keys(values).length === 0 ? <div className="text-[var(--text-secondary)]">No parameters.</div> : null}
    </dl>
  );
}
