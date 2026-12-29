import { useId, type ComponentProps, type ReactNode } from "react";
import { createFormHook, createFormHookContexts, useSelector } from "@tanstack/react-form";
import { Input, Label } from "@orbitid/ui";
import { useLocalizations } from "../../../localization";
import { useComponentElements } from "./appearance";
import { useAutofill } from "./auth-form";

const { fieldContext, formContext, useFieldContext } = createFormHookContexts();

interface FieldProps extends Pick<ComponentProps<"input">, "autoComplete" | "type" | "disabled" | "placeholder" | "autoFocus"> {
  label: string;
  description?: string;
  /** `false` marks the field "Optional"; required fields carry no marker. */
  required?: boolean;
  /** Shown at the end of the label row, e.g. a "Last used" badge. */
  labelAccessory?: ReactNode;
  children?: (input: {
    id: string;
    name: string;
    value: string;
    onChange: (value: string) => void;
    onBlur: () => void;
    "aria-invalid"?: boolean;
    "aria-describedby"?: string;
  }) => ReactNode;
}

function Field({ label, description, required, labelAccessory, children, ...props }: FieldProps) {
  const field = useFieldContext<string>();
  const value = useSelector(field.store, (state) => state.value);
  const error: unknown = useSelector(field.store, (state) => state.meta.errors[0]);
  const message = typeof error === "string" ? error : undefined;
  const input = useAutofill(field.handleChange);
  const { ep } = useComponentElements();
  const { t } = useLocalizations();
  const generatedId = useId();
  const inputId = `${generatedId}-${field.name}`;
  const descriptionId = `${inputId}-description`;
  const errorId = `${inputId}-error`;
  const describedBy = [description ? descriptionId : null, message ? errorId : null].filter(Boolean).join(" ");
  const binding = {
    id: inputId,
    name: field.name,
    value,
    onChange: field.handleChange,
    onBlur: () => {
      // TanStack clears submit errors on blur. Keep them until this field changes.
      if (field.state.meta.isValid) field.handleBlur();
      else field.setMeta((meta) => ({ ...meta, isTouched: true, isBlurred: true }));
    },
    "aria-invalid": message ? true : undefined,
    "aria-describedby": describedBy || undefined,
  };
  const labelElement = (
    <Label htmlFor={inputId} {...ep("formFieldLabel", "text-sm font-medium")}>
      {label}
    </Label>
  );
  // Most fields are required, so only the exceptions are marked: a quiet "Optional" instead of an asterisk on
  // every other label.
  const accessory =
    labelAccessory ?? (required === false ? <OptionalTag label={t("common.optional")} /> : null);
  return (
    <div {...ep("formField", "grid gap-2")}>
      {accessory ? (
        <div className="flex items-center justify-between gap-2">
          {labelElement}
          {accessory}
        </div>
      ) : (
        labelElement
      )}
      {children ? children(binding) : (
        <Input
          {...binding}
          ref={input}
          onChange={(event) => field.handleChange(event.target.value)}
          {...props}
        />
      )}
      {description ? (
        <p id={descriptionId} {...ep("formFieldHintText", "text-xs text-muted-foreground")}>
          {description}
        </p>
      ) : null}
      {message ? (
        <p id={errorId} role="alert" {...ep("formFieldErrorText", "text-xs text-destructive")}>
          {message}
        </p>
      ) : null}
    </div>
  );
}

/** The muted "Optional" at the end of a field's label row. */
export function OptionalTag({ label }: { label: string }) {
  return <span className="text-xs leading-none text-muted-foreground">{label}</span>;
}

export const { useAppForm: useAuthForm } = createFormHook({
  fieldContext,
  formContext,
  fieldComponents: { TextField: Field },
  formComponents: {},
});

export function requiredText(message: string) {
  return { onSubmit: ({ value }: { value: string }) => value.trim() ? undefined : message };
}
