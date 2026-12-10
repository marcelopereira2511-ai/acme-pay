"use server";

import { redirect } from "next/navigation";
import {
  type AskResult,
  postReportQuestion,
  postSupportQuestion,
  UnauthorizedError,
} from "./api/client";
import { requireActive } from "./api/session";
import type { ReportAnswer, SupportAnswer } from "./api/types";
import { askMessage, questionProblem } from "./ask-rules";
import { formField } from "./form-data";

export interface AskState<Answer> {
  readonly error?: string;
  readonly answer?: Answer;
}

const STALE_MERCHANT =
  "This page shows a different merchant from the one you are acting for now. Reload the page.";

/**
 * Puts the person's question to an assistant for the merchant of the session (never one from the
 * form, and the page's must be the session's). The question is checked before the model is asked;
 * the API decides everything else, and what it refuses is said in words written here.
 */
async function put<Answer>(
  shownMerchantId: string,
  formData: FormData,
  call: (merchantId: string, question: string) => Promise<AskResult<Answer>>,
): Promise<AskState<Answer>> {
  const typed = formField(formData, "question") ?? "";
  const problem = questionProblem(typed);
  if (problem !== undefined) {
    return { error: problem };
  }
  const { merchant } = await requireActive();
  if (merchant.merchant_id !== shownMerchantId) {
    return { error: STALE_MERCHANT };
  }
  let result: AskResult<Answer>;
  try {
    result = await call(merchant.merchant_id, typed.trim());
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }
  return result.ok ? { answer: result.answer } : { error: askMessage(result.status, result.code) };
}

/** Asks the support assistant. */
export async function askSupport(
  shownMerchantId: string,
  formData: FormData,
): Promise<AskState<SupportAnswer>> {
  return put(shownMerchantId, formData, postSupportQuestion);
}

/** Asks the data a question in words. */
export async function askReports(
  shownMerchantId: string,
  formData: FormData,
): Promise<AskState<ReportAnswer>> {
  return put(shownMerchantId, formData, postReportQuestion);
}
