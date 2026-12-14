import { PRODUCT_NAME } from "@duoflow/brand";
import { mountExtensionSurface } from "../../src/app/mount-extension-surface";
import { OptionsApp } from "../../src/app/OptionsApp";
import optionsStyles from "../../src/features/settings/options-page.css?inline";
import "../../src/styles/host-document.css";
import sharedStyles from "../../src/styles/shared.css?inline";

mountExtensionSurface({
  surfaceName: "Options",
  initialTitle: PRODUCT_NAME,
  shadowStyles: [sharedStyles, optionsStyles],
  children: <OptionsApp />,
});
