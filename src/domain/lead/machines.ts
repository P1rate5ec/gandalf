import {
	APPOINTMENT_STATUSES,
	type AppointmentStatus,
	LEAD_STATUSES,
	type LeadStatus,
	PENDING_ACTION_STATUSES,
	type PendingActionStatus,
	PRODUCT_REQUEST_STATUSES,
	type ProductRequestStatus,
	TASK_STATUSES,
	type TaskStatus,
} from "../shared/enums.js";
import {
	type Actor,
	allowedNextStatuses,
	canTransition,
	EVERYONE,
	edge,
	type Machine,
	OWNER_ONLY,
	OWNER_OR_SYSTEM,
} from "./machine.js";

export const leadMachine: Machine<LeadStatus> = {
	name: "lead",
	statuses: LEAD_STATUSES,
	transitions: {
		new: [
			edge("contacted", EVERYONE),
			edge("qualified", EVERYONE),
			edge("lost", OWNER_ONLY),
		],
		contacted: [edge("qualified", EVERYONE), edge("lost", OWNER_ONLY)],
		qualified: [
			edge("estimate_scheduled", EVERYONE),
			edge("quoted", OWNER_ONLY),
			edge("lost", OWNER_ONLY),
		],
		estimate_scheduled: [
			edge("quoted", OWNER_ONLY),
			edge("qualified", EVERYONE),
			edge("lost", OWNER_ONLY),
		],
		quoted: [
			edge("won", OWNER_ONLY),
			edge("lost", OWNER_ONLY),
			edge("qualified", EVERYONE),
		],
		won: [],
		lost: [edge("new", OWNER_ONLY)],
	},
};

export const taskMachine: Machine<TaskStatus> = {
	name: "task",
	statuses: TASK_STATUSES,
	transitions: {
		open: [
			edge("in_progress", EVERYONE),
			edge("done", EVERYONE),
			edge("cancelled", EVERYONE),
		],
		in_progress: [
			edge("done", EVERYONE),
			edge("cancelled", EVERYONE),
			edge("open", EVERYONE),
		],
		done: [],
		cancelled: [],
	},
};

export const appointmentMachine: Machine<AppointmentStatus> = {
	name: "appointment",
	statuses: APPOINTMENT_STATUSES,
	transitions: {
		booked: [
			edge("cancelled", EVERYONE),
			edge("completed", OWNER_OR_SYSTEM),
			edge("no_show", OWNER_OR_SYSTEM),
		],
		cancelled: [],
		completed: [],
		no_show: [],
	},
};

export const productRequestMachine: Machine<ProductRequestStatus> = {
	name: "product request",
	statuses: PRODUCT_REQUEST_STATUSES,
	transitions: {
		pending_owner_approval: [
			edge("approved", OWNER_ONLY),
			edge("rejected", OWNER_ONLY),
			edge("cancelled", EVERYONE),
		],
		approved: [edge("fulfilled", OWNER_ONLY), edge("cancelled", EVERYONE)],
		rejected: [],
		cancelled: [],
		fulfilled: [],
	},
};

export const pendingActionMachine: Machine<PendingActionStatus> = {
	name: "pending action",
	statuses: PENDING_ACTION_STATUSES,
	transitions: {
		proposed: [
			edge("confirmed", EVERYONE),
			edge("superseded", EVERYONE),
			edge("expired", OWNER_OR_SYSTEM),
			edge("declined", EVERYONE),
		],
		confirmed: [edge("failed", ["system"])],
		superseded: [],
		expired: [],
		declined: [],
		failed: [],
	},
};

export const canTransitionLead = (
	from: LeadStatus,
	to: LeadStatus,
	actor: Actor,
) => canTransition(leadMachine, from, to, actor);
export const allowedNextLeadStatuses = (from: LeadStatus, actor: Actor) =>
	allowedNextStatuses(leadMachine, from, actor);

export const canTransitionTask = (
	from: TaskStatus,
	to: TaskStatus,
	actor: Actor,
) => canTransition(taskMachine, from, to, actor);
export const allowedNextTaskStatuses = (from: TaskStatus, actor: Actor) =>
	allowedNextStatuses(taskMachine, from, actor);

export const canTransitionAppointment = (
	from: AppointmentStatus,
	to: AppointmentStatus,
	actor: Actor,
) => canTransition(appointmentMachine, from, to, actor);
export const allowedNextAppointmentStatuses = (
	from: AppointmentStatus,
	actor: Actor,
) => allowedNextStatuses(appointmentMachine, from, actor);

export const canTransitionProductRequest = (
	from: ProductRequestStatus,
	to: ProductRequestStatus,
	actor: Actor,
) => canTransition(productRequestMachine, from, to, actor);
export const allowedNextProductRequestStatuses = (
	from: ProductRequestStatus,
	actor: Actor,
) => allowedNextStatuses(productRequestMachine, from, actor);

export const canTransitionPendingAction = (
	from: PendingActionStatus,
	to: PendingActionStatus,
	actor: Actor,
) => canTransition(pendingActionMachine, from, to, actor);
export const allowedNextPendingActionStatuses = (
	from: PendingActionStatus,
	actor: Actor,
) => allowedNextStatuses(pendingActionMachine, from, actor);
