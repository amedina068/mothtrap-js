import { label } from "./label.js";
import "./main.css";
import Worker from "./worker.js?worker";

window.startWorker = () => new Worker().postMessage(label("worker"));
window.openCart = async () => {
  const { openCart } = await import("./cart.js");
  openCart(label("cart"));
};
document.title = label("shop");
