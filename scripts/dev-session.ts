// Solo desarrollo local: crea una sesión para revisar el panel sin mandar mail.
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { prisma } from "../lib/db/client";
import { ensureWorkspaceForUser } from "../lib/workspace";

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("solo en desarrollo");
  const email = process.argv[2];
  const user = await prisma.user.upsert({ where: { email }, create: { email }, update: {} });
  await ensureWorkspaceForUser(user.id, email);
  const sessionToken = randomBytes(32).toString("hex");
  await prisma.session.create({ data: { sessionToken, userId: user.id, expires: new Date(Date.now() + 86400000) } });
  console.log(sessionToken);
  await prisma.$disconnect();
}
main();
