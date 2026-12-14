import { PRODUCT_NAME } from "@duoflow/brand";
import { mountExtensionSurface } from "../../src/app/mount-extension-surface";
import { WelcomeApp } from "./App";
import "./welcome.css";

mountExtensionSurface({
  surfaceName: "Welcome",
  initialTitle: PRODUCT_NAME,
  useShadow: false,
  children: <WelcomeApp />,
});
