import { fireEvent, render, screen } from "@testing-library/react"
import { expect, it } from "vitest"
import { useForm } from "react-hook-form"
import {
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
    <Form {...form}>
      <FormField
        control={form.control}
        name="email"
        rules={{ required: "Enter an email" }}
        render={({ field }) => (
          <FormItem>
            <FormLabel>Email</FormLabel>
            <FormControl>
              <input {...field} />
            </FormControl>
            <FormDescription>Account email</FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      <button onClick={() => void form.trigger()}>Validate</button>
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
