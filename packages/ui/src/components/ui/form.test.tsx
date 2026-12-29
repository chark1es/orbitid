import { fireEvent, render, screen } from "@testing-library/react"
import { expect, it } from "vitest"
import { useForm } from "@tanstack/react-form"
import {
  useAppForm,
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "../../index"

function Example() {
  const form = useForm({ defaultValues: { email: "" } })
  return (
    <Form form={form}>
      <form.Field
        name="email"
        validators={{ onSubmit: ({ value }) => value ? undefined : "Enter an email" }}
      >
        {(field) => (
          <FormField field={field}>
            <FormItem>
              <FormLabel>Email</FormLabel>
              <FormControl>
                <input
                  name={field.name}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                />
              </FormControl>
              <FormDescription>Account email</FormDescription>
              <FormMessage />
            </FormItem>
          </FormField>
        )}
      </form.Field>
      <button onClick={() => void form.handleSubmit()}>Validate</button>
    </Form>
  )
}

it("preserves the field slots, accessible names and message links on validation", async () => {
  render(<Example />)
  const input = screen.getByLabelText("Email")
  const hint = screen.getByText("Account email")
  const label = screen.getByText("Email")
  expect(input.getAttribute("data-slot")).toBe("form-control")
  expect(input.closest('[data-slot="form-item"]')).toBeTruthy()
  expect(label.getAttribute("data-slot")).toBe("form-label")
  expect(label.getAttribute("for")).toBe(input.id)
  expect(label.getAttribute("data-error")).toBe("false")
  expect(hint.getAttribute("data-slot")).toBe("form-description")
  expect(hint.id).toBe(`${input.id}-description`)
  expect(input.getAttribute("aria-describedby")).toBe(hint.id)
  expect(input.getAttribute("aria-invalid")).toBe("false")

  fireEvent.click(screen.getByRole("button", { name: "Validate" }))
  const error = await screen.findByText("Enter an email")
  expect(error.getAttribute("data-slot")).toBe("form-message")
  expect(error.id).toBe(`${input.id}-message`)
  expect(input.getAttribute("aria-invalid")).toBe("true")
  expect(input.getAttribute("aria-describedby")).toBe(`${hint.id} ${error.id}`)
  expect(label.getAttribute("data-error")).toBe("true")
})

function Composed() {
  const form = useAppForm({ defaultValues: { email: "" } })
  return (
    <form.AppForm>
      <form.AppField
        name="email"
        validators={{ onChange: ({ value }) => value.includes("@") ? undefined : { message: "Missing @" } }}
      >
        {(field) => (
          <field.FormItem>
            <field.FormLabel>Email</field.FormLabel>
            <field.FormControl>
              <input
                name={field.name}
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
              />
            </field.FormControl>
            <field.FormMessage />
          </field.FormItem>
        )}
      </form.AppField>
    </form.AppForm>
  )
}

it("subscribes the composed controls to object errors and clears the message on correction", () => {
  render(<Composed />)
  const input = screen.getByLabelText("Email")
  fireEvent.change(input, { target: { value: "ada" } })
  expect(screen.getByRole("alert").textContent).toBe("Missing @")
  fireEvent.change(input, { target: { value: "ada@example.org" } })
  expect(screen.queryByRole("alert")).toBeNull()
  expect(input.getAttribute("aria-invalid")).toBe("false")
})
