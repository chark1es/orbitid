"use client"

import * as React from "react"
import { cn } from "../../lib/utils"
import type { Label as LabelPrimitive } from "radix-ui"
import { Slot } from "radix-ui"
import {
  createFormHook,
  createFormHookContexts,
  useSelector,
  type AnyFieldApi,
  type AnyFormApi,
} from "@tanstack/react-form"

import { Label } from "./label"

const { fieldContext, formContext, useFieldContext, useFormContext } = createFormHookContexts()

/** Context providers for consumers using TanStack's unbound useForm and form.Field. */
function Form({ form, children }: React.PropsWithChildren<{ form: AnyFormApi }>) {
  return <formContext.Provider value={form}>{children}</formContext.Provider>
}

function FormField({ field, children }: React.PropsWithChildren<{ field: AnyFieldApi }>) {
  return <fieldContext.Provider value={field}>{children}</fieldContext.Provider>
}

function errorMessage(error: unknown) {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message ?? "")
  }
  return String(error ?? "")
}

function useFormField() {
  const field = useFieldContext<unknown>()
  const { id } = React.useContext(FormItemContext)
  const meta = useSelector(field.store, (state) => state.meta)
  const message = errorMessage(meta.errors[0])

  return {
    id,
    name: field.name,
    formItemId: `${id}-form-item`,
    formDescriptionId: `${id}-form-item-description`,
    formMessageId: `${id}-form-item-message`,
    invalid: !meta.isValid,
    isDirty: meta.isDirty,
    isTouched: meta.isTouched,
    isValidating: meta.isValidating,
    error: message ? { message } : undefined,
  }
}

type FormItemContextValue = {
  id: string
}

const FormItemContext = React.createContext<FormItemContextValue>(
  {} as FormItemContextValue
)

function FormItem({ className, ...props }: React.ComponentProps<"div">) {
  const id = React.useId()

  return (
    <FormItemContext.Provider value={{ id }}>
      <div
        data-slot="form-item"
        className={cn("grid gap-2", className)}
        {...props}
      />
    </FormItemContext.Provider>
  )
}

function FormLabel({
  className,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root>) {
  const { error, formItemId } = useFormField()

  return (
    <Label
      data-slot="form-label"
      data-error={!!error}
      className={cn("data-[error=true]:text-destructive", className)}
      htmlFor={formItemId}
      {...props}
    />
  )
}

function FormControl({ ...props }: React.ComponentProps<typeof Slot.Root>) {
  const { error, formItemId, formDescriptionId, formMessageId } = useFormField()

  return (
    <Slot.Root
      data-slot="form-control"
      id={formItemId}
      aria-describedby={
        !error
          ? `${formDescriptionId}`
          : `${formDescriptionId} ${formMessageId}`
      }
      aria-invalid={!!error}
      {...props}
    />
  )
}

function FormDescription({ className, ...props }: React.ComponentProps<"p">) {
  const { formDescriptionId } = useFormField()

  return (
    <p
      data-slot="form-description"
      id={formDescriptionId}
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

function FormMessage({ className, ...props }: React.ComponentProps<"p">) {
  const { error, formMessageId } = useFormField()
  const body = error?.message ?? props.children

  if (!body) {
    return null
  }

  return (
    <p
      role="alert"
      data-slot="form-message"
      id={formMessageId}
      className={cn("text-sm text-destructive", className)}
      {...props}
    >
      {body}
    </p>
  )
}

/** form.AppForm and form.AppField supply the same contexts as Form and FormField. */
const { useAppForm } = createFormHook({
  fieldContext,
  formContext,
  fieldComponents: { FormItem, FormLabel, FormControl, FormDescription, FormMessage },
  formComponents: {},
})

export {
  useAppForm,
  useFieldContext,
  useFormContext,
  useFormField,
  Form,
  FormItem,
  FormLabel,
  FormControl,
  FormDescription,
  FormMessage,
  FormField,
}
