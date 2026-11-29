import env from "../../../config/env.js";
import TextractHwrProvider from "./textract.provider.js";
import PaddleHwrProvider from "./paddle.provider.js";
import MockHwrProvider from "./mock.provider.js";

export class HwrProviderFactory {
  static getProvider(providerOverride) {
    const providerType = String(
      providerOverride || env.AI?.HWR_PROVIDER || "textract"
    )
      .toLowerCase()
      .trim();

    switch (providerType) {
      case "textract":
      case "hybrid":
        return new TextractHwrProvider();
      case "paddle":
      case "paddleocr":
        return new PaddleHwrProvider();
      case "mock":
        return new MockHwrProvider();
      default:
        throw new Error(
          `Unsupported HWR provider: '${providerType}'. Only Amazon Textract ('textract', default) and PaddleOCR ('paddle', secondary) are supported.`
        );
    }
  }

  static getSecondaryProvider() {
    return new PaddleHwrProvider();
  }
}

export default HwrProviderFactory;
