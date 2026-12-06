import "./polyfills";
import "./style.css";
import("./app").then(({ mount }) => mount(document.getElementById("app")!));
