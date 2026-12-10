import { randomBytes } from "node:crypto"

// The same proof tags the app's own event streams and identifies them to its local service at exit.
export const desktopInstanceProof = randomBytes(32).toString("hex")
