import env from "../../../config/env.js";
import ApiError from "../../../utils/ApiError.js";
import { STATUS_CODES } from "../../../constants/statusCodes.js";
import MockLlmProvider from "./mock.provider.js";
import OpenAiLlmProvider from "./openai.provider.js";

export class LlmProviderFactory {
  static getProvider() {
    const apiKey = env.AI?.OPENAI_API_KEY;
    const allowMock =
      process.env.COMPETITION_DEMO_MODE === "true" ||
      process.env.ALLOW_MOCK_LLM === "true" ||
      process.env.ALLOW_MOCK_LLM_E2E === "true";

    if (!apiKey || apiKey === "mock-api-key-for-development") {
      if (allowMock) {
        return new MockLlmProvider();
      }
      throw new ApiError(
        STATUS_CODES.SERVICE_UNAVAILABLE,
        "Live LLM provider is not configured (OPENAI_API_KEY missing or invalid). Enable COMPETITION_DEMO_MODE=true for prepared demo evaluation."
      );
    }

    return new OpenAiLlmProvider();
  }
}

export default LlmProviderFactory;

