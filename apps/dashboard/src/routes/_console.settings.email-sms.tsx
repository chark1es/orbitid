import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import SettingsEmailSmsPage from "../pages/settings-email-sms";

export const Route = createFileRoute("/_console/settings/email-sms")({
  head: consoleHead,
  component: SettingsEmailSmsPage,
});
