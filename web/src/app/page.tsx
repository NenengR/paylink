import { redirect } from "next/navigation";

// The product lives at /paylinks. The old landing page (the developer Setup
// checklist) now lives at /setup.
export default function HomePage() {
  redirect("/paylinks");
}
