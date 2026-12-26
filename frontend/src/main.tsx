import { mount } from "underreact";
import "./styles/app.css";
import App from "./App";

const root = document.getElementById("root") as HTMLElement;
root.replaceChildren();
mount(root, App);
