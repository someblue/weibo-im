import { closeRegistry } from "../accounts/registry";
import { closeStore } from "./db";

/** Detach both stores now. Await the reader threads and final checkpoint before removing files. */
export async function closeDatabases(): Promise<void> {
  try {
    return closeStore();
  } finally {
    closeRegistry();
  }
}
