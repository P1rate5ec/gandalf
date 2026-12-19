import { type AnyToolDefinition, ToolRegistry } from "../registry.js";
import { bookAppointmentTool } from "./book_appointment.js";
import { cancelAppointmentTool } from "./cancel_appointment.js";
import { checkServiceAreaTool } from "./check_service_area.js";
import { createLeadTool } from "./create_lead.js";
import { endCallTool } from "./end_call.js";
import { evaluateOfferTool } from "./evaluate_offer.js";
import { findAppointmentSlotsTool } from "./find_appointment_slots.js";
import { getBusinessInfoTool } from "./get_business_info.js";
import { getMyAppointmentsTool } from "./get_my_appointments.js";
import { getProductQuoteTool } from "./get_product_quote.js";
import { recordRequestTool } from "./record_request.js";
import { reportUrgentSituationTool } from "./report_urgent_situation.js";
import { requestCallbackTool } from "./request_callback.js";
import { requestConfirmationMessageTool } from "./request_confirmation_message.js";
import { requestProductHoldTool } from "./request_product_hold.js";
import { rescheduleAppointmentTool } from "./reschedule_appointment.js";
import { saveCallerDetailsTool } from "./save_caller_details.js";
import { searchProductsTool } from "./search_products.js";
import { transferToHumanTool } from "./transfer_to_human.js";

/**
 * D-030 (SEC-8): the public tool list and every definition in it are frozen at module load, so
 * nothing can add, remove, reorder or replace a tool, or swap a tool's handler, scope or tier.
 */
export const PUBLIC_TOOL_DEFINITIONS: readonly AnyToolDefinition[] =
	Object.freeze(
		[
			getBusinessInfoTool,
			checkServiceAreaTool,
			saveCallerDetailsTool,
			createLeadTool,
			findAppointmentSlotsTool,
			bookAppointmentTool,
			getMyAppointmentsTool,
			rescheduleAppointmentTool,
			cancelAppointmentTool,
			searchProductsTool,
			getProductQuoteTool,
			requestProductHoldTool,
			evaluateOfferTool,
			requestCallbackTool,
			recordRequestTool,
			requestConfirmationMessageTool,
			transferToHumanTool,
			reportUrgentSituationTool,
			endCallTool,
		].map((definition) => Object.freeze(definition)),
	);

/** The only tools the receptionist can see. Service dependencies arrive per call in ToolContext. */
export function createPublicToolRegistry(): ToolRegistry {
	return new ToolRegistry("public", PUBLIC_TOOL_DEFINITIONS);
}
