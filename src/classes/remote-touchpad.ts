import { css, CSSResult, html, PropertyValues } from 'lit';
import { customElement, eventOptions, property } from 'lit/decorators.js';

import {
	ActionType,
	DirectionAction,
	IActions,
	ITouchpadConfig,
} from '../models/interfaces';

import {
	DIRECTION_KEYS,
	DOUBLE_TAP_WINDOW,
	DRAG_THRESHOLD,
	HOLD_TIME,
	NAVIGATION_KEYS,
	REPEAT_DELAY,
	SAMPLING_DELAY,
	SWIPE_THRESHOLD,
} from '../models/constants';
import { buildStyles } from '../utils/styles';
import { BaseRemoteElement } from './base-remote-element';

const WHEEL_THRESHOLD = 25;
const WHEEL_STEP_PX = 180;
const WHEEL_MOMENTUM_STEP_PX = 550;
const WHEEL_MOMENTUM_MIN_DELTA = 16;
const WHEEL_MIN_INTERVAL_MS = 120;
const WHEEL_IDLE_MS = 160;

@customElement('remote-touchpad')
export class RemoteTouchpad extends BaseRemoteElement {
	@property() config!: ITouchpadConfig;

	clickTimer?: ReturnType<typeof setTimeout>;
	clickCount: number = 0;

	holdTimer?: ReturnType<typeof setTimeout>;
	holdInterval?: ReturnType<typeof setInterval>;
	hold: boolean = false;
	holdStart: boolean = false;
	holdMove: boolean = false;
	direction?: DirectionAction;
	fireDragAction: boolean = true;

	wheelIdleTimer?: ReturnType<typeof setTimeout>;
	wheelAccX: number = 0;
	wheelAccY: number = 0;
	wheelTrack?: {
		axis: 'x' | 'y';
		sign: number;
		firedAt: number;
		stepAcc: number;
		revAcc: number;
		crossAcc: number;
		inMomentum: boolean;
	};

	async onClick(e: PointerEvent) {
		e.stopImmediatePropagation();
		this.clickCount++;
		const multiPrefix = this.getMultiPrefix();

		if (
			this.renderTemplate(this.config.double_tap_action?.action ?? 'none') !=
				'none' ||
			this.renderTemplate(
				this.config.multi_double_tap_action?.action ?? 'none',
			) != 'none'
		) {
			// Double tap action is defined
			const doubleTapAction: ActionType = `${
				this.pointers > 2 ? 'multi_' : ''
			}double_tap_action`;

			if (this.clickCount > 1) {
				// Double tap action is triggered
				this.fireHapticEvent('success');
				await this.sendAction(doubleTapAction);
				this.endAction();
			} else {
				// Single tap action is triggered if double tap is not within window
				if (!this.clickTimer) {
					const doubleTapWindow = this.renderTemplate(
						this.config[doubleTapAction]?.double_tap_window ??
							this.config.double_tap_action?.double_tap_window ??
							this.config.card?.double_tap_window ??
							DOUBLE_TAP_WINDOW,
					) as number;
					this.clickTimer = setTimeout(async () => {
						this.fireHapticEvent('light');
						await this.sendAction(`${multiPrefix}tap_action`);
						this.endAction();
					}, doubleTapWindow);
				}
			}
		} else {
			// No double tap action defined, tap action is triggered
			this.fireHapticEvent('light');
			await this.sendAction(`${multiPrefix}tap_action`);
			this.endAction();
		}
	}

	async onPointerDown(e: PointerEvent) {
		super.onPointerDown(e);
		this.holdStart = true;
		this.swiping = false;

		if (!this.holdTimer) {
			this.setHoldTimer();
		}
	}

	async onPointerUp(e: PointerEvent) {
		super.onPointerUp(e);
		if (this.hold || this.holdMove) {
			e.stopImmediatePropagation();
			if (e.cancelable) {
				e.preventDefault();
			}
			let holdMove = false;
			if (this.pointers > 1) {
				holdMove = true;
			}
			this.endAction();
			if (holdMove) {
				this.holdMove = true;
			}
		} else if (!this.holdMove && (!('isPrimary' in e) || e.isPrimary)) {
			await this.onClick(e);
		}
	}

	async onPointerMove(e: PointerEvent) {
		if (!this.initialX || !this.initialY || !this.holdStart) {
			return;
		}
		super.onPointerMove(e);
		const multiPrefix = this.getMultiPrefix();

		// Only consider significant enough movement
		const totalDeltaX = (this.currentX ?? 0) - this.initialX;
		const totalDeltaY = (this.currentY ?? 0) - this.initialY;
		if (
			this.renderTemplate(
				this.config[`${multiPrefix}drag_action`]?.action ?? 'none',
			) != 'none'
		) {
			// Drag actions
			const sensitivity = this.renderTemplate(
				this.config[`${multiPrefix}drag_action`]?.touch_threshold ??
					this.config.drag_action?.touch_threshold ??
					DRAG_THRESHOLD,
			) as number;
			if (
				this.holdMove ||
				Math.abs(Math.abs(totalDeltaX) - Math.abs(totalDeltaY)) > sensitivity
			) {
				if (this.fireDragAction) {
					clearTimeout(this.holdTimer);
					this.holdTimer = undefined;
					this.holdMove = true;

					const repeatDelay = this.renderTemplate(
						this.config[`${multiPrefix}drag_action`]?.repeat_delay ??
							SAMPLING_DELAY,
					) as number;
					if (repeatDelay) {
						this.fireDragAction = false;
						setTimeout(() => {
							this.fireDragAction = true;
						}, repeatDelay);
					}

					await this.sendAction(`${multiPrefix}drag_action`);
				}
			}
		} else {
			// Swipe actions
			const sensitivity = this.renderTemplate(
				this.config?.touch_threshold ?? SWIPE_THRESHOLD,
			) as number;
			if (
				Math.abs(Math.abs(totalDeltaX) - Math.abs(totalDeltaY)) > sensitivity
			) {
				// Directional actions
				if (Math.abs(totalDeltaX) > Math.abs(totalDeltaY)) {
					this.direction = totalDeltaX < 0 ? 'left' : 'right';
				} else {
					this.direction = totalDeltaY < 0 ? 'up' : 'down';
				}
				if (!this.holdMove) {
					this.fireHapticEvent('light');
					await this.sendAction(
						`${multiPrefix}tap_action`,
						this.getDirectionActions(),
					);
					this.holdMove = true;

					if (this.holdTimer) {
						this.setHoldTimer();
					}
				}
			}
		}
	}

	endAction() {
		clearTimeout(this.clickTimer as ReturnType<typeof setTimeout>);
		this.clickTimer = undefined;
		this.clickCount = 0;

		clearTimeout(this.holdTimer as ReturnType<typeof setTimeout>);
		clearInterval(this.holdInterval as ReturnType<typeof setInterval>);
		this.holdTimer = undefined;
		this.holdInterval = undefined;

		this.hold = false;
		this.holdStart = false;
		this.holdMove = false;
		this.direction = undefined;

		super.endAction();
	}

	getDirectionActions(): IActions {
		return (
			this.direction ? this.config[this.direction] : this.config
		) as IActions;
	}

	getMultiPrefix(): 'multi_' | '' {
		return this.pointers > 1 ? 'multi_' : '';
	}

	setHoldTimer() {
		const holdAction = `${this.getMultiPrefix()}hold_action`;
		const actions = this.getDirectionActions();

		const holdTime = this.renderTemplate(
			actions[holdAction as ActionType]?.hold_time ??
				this.config.card?.hold_time ??
				HOLD_TIME,
		) as number;

		clearTimeout(this.holdTimer);
		this.holdTimer = setTimeout(async () => {
			this.hold = true;
			const actions = this.getDirectionActions();
			const multiPrefix = this.getMultiPrefix();

			const repeat =
				this.renderTemplate(
					actions[`${multiPrefix}hold_action`]?.action as string,
				) == 'repeat';
			if (repeat) {
				const repeatDelay = this.renderTemplate(
					actions[`${multiPrefix}hold_action`]?.repeat_delay ??
						actions.hold_action?.repeat_delay ??
						this.config.card?.repeat_delay ??
						REPEAT_DELAY,
				) as number;
				if (!this.holdInterval) {
					this.holdInterval = setInterval(async () => {
						this.fireHapticEvent('selection');
						await this.sendAction(
							`${this.getMultiPrefix()}tap_action`,
							this.getDirectionActions(),
						);
					}, repeatDelay);
				}
			} else {
				this.fireHapticEvent('medium');
				await this.sendAction(`${multiPrefix}hold_action`, actions);
			}
		}, holdTime);
	}

	resetWheel() {
		clearTimeout(this.wheelIdleTimer);
		this.wheelIdleTimer = undefined;
		this.wheelAccX = 0;
		this.wheelAccY = 0;
		this.wheelTrack = undefined;
	}

	async fireWheelStep(
		axis: 'x' | 'y',
		sign: number,
		now: number,
		inMomentum: boolean = false,
	) {
		this.wheelTrack = {
			axis,
			sign,
			firedAt: now,
			stepAcc: 0,
			revAcc: 0,
			crossAcc: 0,
			inMomentum,
		};
		this.wheelAccX = 0;
		this.wheelAccY = 0;

		const direction: DirectionAction =
			axis === 'x' ? (sign > 0 ? 'right' : 'left') : sign > 0 ? 'down' : 'up';
		const actions = this.config[direction] as IActions | undefined;
		if (actions) {
			this.fireHapticEvent('light');
			await this.sendAction('tap_action', actions);
		}
	}

	@eventOptions({ passive: false })
	async onWheel(e: WheelEvent & { readonly momentum?: boolean }) {
		if (e.ctrlKey) {
			return;
		}
		if (e.cancelable) {
			e.preventDefault();
		}
		e.stopPropagation();

		const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
		const dx = e.deltaX * scale;
		const dy = e.deltaY * scale;
		const now = performance.now();

		if (e.momentum) {
			const track = this.wheelTrack;
			if (!track) {
				return;
			}
			if (!track.inMomentum) {
				track.inMomentum = true;
				track.stepAcc = 0;
			}

			const sameDelta = track.axis === 'x' ? dx : dy;
			const sameMag = Math.abs(sameDelta);
			if (sameDelta * track.sign <= 0 || sameMag < WHEEL_MOMENTUM_MIN_DELTA) {
				this.resetWheel();
				return;
			}

			clearTimeout(this.wheelIdleTimer);
			this.wheelIdleTimer = setTimeout(() => this.resetWheel(), WHEEL_IDLE_MS);

			track.stepAcc += sameMag;
			if (
				track.stepAcc >= WHEEL_MOMENTUM_STEP_PX &&
				now - track.firedAt >= WHEEL_MIN_INTERVAL_MS
			) {
				await this.fireWheelStep(track.axis, track.sign, now, true);
			}
			return;
		}

		if (this.wheelTrack?.inMomentum) {
			this.resetWheel();
		}

		clearTimeout(this.wheelIdleTimer);
		this.wheelIdleTimer = setTimeout(() => this.resetWheel(), WHEEL_IDLE_MS);

		if (this.wheelTrack) {
			const track = this.wheelTrack;
			const sameDelta = track.axis === 'x' ? dx : dy;
			const otherDelta = track.axis === 'x' ? dy : dx;
			const sameMag = Math.abs(sameDelta);
			const otherMag = Math.abs(otherDelta);

			if (sameDelta * track.sign > 0) {
				track.stepAcc += sameMag;
				track.revAcc = 0;
			} else if (sameDelta * track.sign < 0 && sameMag >= otherMag) {
				track.stepAcc = 0;
				track.revAcc += sameMag;
			}

			if (otherMag >= sameMag * 2 && otherDelta !== 0) {
				if (otherDelta * track.crossAcc < 0) {
					track.crossAcc = 0;
				}
				track.crossAcc += otherDelta;
			} else if (sameMag > otherMag) {
				track.crossAcc = 0;
			}

			if (now - track.firedAt < WHEEL_MIN_INTERVAL_MS) {
				return;
			}

			if (track.revAcc >= WHEEL_THRESHOLD) {
				await this.fireWheelStep(track.axis, -track.sign, now);
			} else if (Math.abs(track.crossAcc) >= WHEEL_THRESHOLD) {
				await this.fireWheelStep(
					track.axis === 'x' ? 'y' : 'x',
					Math.sign(track.crossAcc),
					now,
				);
			} else if (track.stepAcc >= WHEEL_STEP_PX) {
				await this.fireWheelStep(track.axis, track.sign, now);
			}
			return;
		}

		this.wheelAccX += dx;
		this.wheelAccY += dy;

		const absX = Math.abs(this.wheelAccX);
		const absY = Math.abs(this.wheelAccY);
		if (Math.max(absX, absY) < WHEEL_THRESHOLD) {
			return;
		}

		const horizontal = absX > absY;
		await this.fireWheelStep(
			horizontal ? 'x' : 'y',
			Math.sign(horizontal ? this.wheelAccX : this.wheelAccY),
			now,
		);
	}

	disconnectedCallback() {
		this.resetWheel();
		super.disconnectedCallback();
	}

	render() {
		return html`
			<toucharea
				part="toucharea"
				tabindex="0"
				@pointerdown=${this.onPointerDown}
				@pointerup=${this.onPointerUp}
				@pointermove=${this.onPointerMove}
				@pointercancel=${this.onPointerCancel}
				@pointerleave=${this.onPointerLeave}
				@contextmenu=${this.onContextMenu}
				@wheel=${this.onWheel}
			>
				<div class="toucharea-row" part="top-row">
					<remote-icon-label
						id="up"
						part="up"
						.hass=${this.hass}
						.config=${this.config.up ?? {}}
						.icons=${this.icons}
					></remote-icon-label>
				</div>
				<div class="toucharea-row" part="center-row">
					<remote-icon-label
						id="left"
						part="left"
						.hass=${this.hass}
						.config=${this.config.left ?? {}}
						.icons=${this.icons}
					></remote-icon-label>
					<remote-icon-label
						id="center"
						part="center"
						.hass=${this.hass}
						.config=${this.config}
						.icons=${this.icons}
					></remote-icon-label>
					<remote-icon-label
						id="right"
						part="right"
						.hass=${this.hass}
						.config=${this.config.right ?? {}}
						.icons=${this.icons}
					></remote-icon-label>
				</div>
				<div class="toucharea-row" part="bottom-row">
					<remote-icon-label
						id="down"
						part="down"
						.hass=${this.hass}
						.config=${this.config.down ?? {}}
						.icons=${this.icons}
					></remote-icon-label>
				</div>
				${this.buildRipple()}
			</toucharea>
			${buildStyles(this.styles)}
		`;
	}

	shouldUpdate(changedProperties: PropertyValues) {
		const should = super.shouldUpdate(changedProperties);
		if (should) {
			return true;
		}

		// Update child hass objects if not updating
		const children = (this.shadowRoot?.querySelectorAll('remote-icon-label') ??
			[]) as BaseRemoteElement[];
		for (const child of children) {
			child.hass = this.hass;
		}

		return false;
	}

	firstUpdated() {
		super.firstUpdated();
		this.removeAttribute('tabindex');
		const children =
			this.shadowRoot?.querySelectorAll('remote-icon-label') ?? [];
		for (const child of children) {
			child.removeAttribute('tabindex');
		}
	}

	async onKey(e: KeyboardEvent) {
		if (NAVIGATION_KEYS.includes(e.key)) {
			e.preventDefault();
			e.stopImmediatePropagation();
			if (!e.repeat) {
				if (e.shiftKey) {
					this.pointers++;
				}
				const direction = e.type == 'keydown' ? 'Down' : 'Up';

				await this[`onPointer${direction}`](
					new window.PointerEvent(`pointer${direction.toLowerCase()}`, {
						...e,
						isPrimary: true,
						clientX: 64,
						clientY: 64,
					}),
				);
				if (direction == 'Up') {
					this.holdMove = false;
				}

				if (direction == 'Down' && DIRECTION_KEYS.includes(e.key)) {
					e.preventDefault();

					if (!e.repeat) {
						await this.onPointerMove(
							new window.PointerEvent('pointermove', {
								...e,
								isPrimary: true,
								clientX:
									64 +
									(e.key == 'ArrowRight' ? 32 : e.key == 'ArrowLeft' ? -32 : 0),
								clientY:
									64 +
									(e.key == 'ArrowUp' ? -32 : e.key == 'ArrowDown' ? 32 : 0),
							}),
						);
					}
				}
			}
		}
	}

	static get styles(): CSSResult | CSSResult[] {
		return [
			super.styles as CSSResult,
			css`
				:host {
					display: contents;

					--mdc-ripple-press-opacity: 0.04;
				}

				toucharea {
					border-radius: 32px;
					flex-grow: 1;
					height: 250px;
					width: -moz-available;
					width: -webkit-fill-available;
					width: fill-available;
					background: var(
						--lovelace-background,
						var(--primary-background-color, rgb(111, 118, 125))
					);
					touch-action: none;
					overscroll-behavior: none;
					text-align: center;
					position: relative;
					overflow: hidden;
					display: flex;
					flex-direction: column;
					flex-wrap: nowrap;
					justify-content: space-between;
					pointer-events: all;
					transition: box-shadow 180ms ease-in-out;
				}
				toucharea:focus-visible {
					box-shadow: 0 0 0 2px var(--icon-color, var(--primary-text-color));
				}

				.toucharea-row {
					min-height: var(--icon-size, 48px);
					display: flex;
					flex-direction: row;
					flex-wrap: nowrap;
					width: -moz-available;
					width: -webkit-fill-available;
					width: fill-available;
					justify-content: space-around;
					align-items: center;
				}
			`,
		];
	}
}

@customElement('remote-icon-label')
export class IconLabelContainer extends BaseRemoteElement {
	render() {
		return html`
			${this.buildIcon(this.icon)}${this.buildLabel(this.label)}
			${buildStyles(this.styles)}
		`;
	}
}
