import { label } from "./label.js";

// The number of this line is in a test.
export function openCart(title) {
  throw new Error(`No cart for ${title}, ${label("order")}`);
}
