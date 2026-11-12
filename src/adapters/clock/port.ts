/** Source of the current instant. Domain and services take time only through this port. */
export interface Clock {
	now(): Date;
}
