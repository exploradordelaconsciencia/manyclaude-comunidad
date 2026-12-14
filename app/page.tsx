import { redirect } from "next/navigation";

// Herramienta privada de una sola marca: no hay landing pública.
export default function Home() {
  redirect("/login");
}
