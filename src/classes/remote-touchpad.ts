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
const WHEEL_IDLE_MS = 160;

const POINTER_STEP_PX = 150;

const TOUCH_STEP_PX = 70;
const TOUCH_MOMENTUM_STEP_PX = 140;
const TOUCH_MOMENTUM_INTERVAL_MS = 90;
const TOUCH_MOMENTUM_DECAY = 0.997;
const TOUCH_MOMENTUM_START_VELOCITY = 1.2;
const TOUCH_MOMENTUM_STOP_VELOCITY = 0.7;
const TOUCH_SAMPLE_WINDOW_MS = 40;
const TOUCH_MAX_RELEASE_IDLE_MS = 60;

const SCROLL_MIN_INTERVAL_MS = 120;

interface IScrollTrack {
	axis: 'x' | 'y';
	sign: number;
	firedAt: number;
	stepAcc: number;
	revAcc: number;
	crossAcc: number;
	inMomentum?: boolean;
}

interface IScrollChannel {
	accX: number;
	accY: number;
	track?: IScrollTrack;
}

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

	pointerScroll: IScrollChannel = { accX: 0, accY: 0 };

	touchScroll: IScrollChannel = { accX: 0, accY: 0 };
	touchSamples: { x: number; y: number; t: number }[] = [];
	touchMomentumFrame?: number;

	wheelIdleTimer?: ReturnType<typeof setTimeout>;
	wheelScroll: IScrollChannel = { accX: 0, accY: 0 };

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
		if (e.pointerType === 'mouse' && e.button !== 0) {
			return;
		}
		this.resetWheel();
		const braked = this.stopTouchMomentum();
		if (e.pointerType === 'mouse') {
			try {
				(e.currentTarget as Element)?.setPointerCapture?.(e.pointerId);
			} catch {
				// Ignore if pointer capture is unavailable
			}
		}

		super.onPointerDown(e);
		if (e.pointerType === 'touch' && e.isPrimary) {
			this.touchSamples = [
				{ x: e.clientX, y: e.clientY, t: performance.now() },
			];
		}
		this.holdStart = true;

		if (braked) {
			this.holdMove = true;
		} else if (!this.holdTimer) {
			this.setHoldTimer();
		}
	}

	async onPointerUp(e: PointerEvent) {
		if (
			(e.pointerType === 'mouse' && e.button !== 0) ||
			(!this.holdStart && !this.holdMove)
		) {
			return;
		}
		const track = this.touchScroll.track;
		const samples = this.touchSamples;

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
			if (e.pointerType === 'touch' && e.isPrimary && !holdMove && track) {
				this.startTouchMomentum(track, samples);
			}
		} else if (e.isPrimary) {
			await this.onClick(e);
		}
	}

	async onPointerMove(e: PointerEvent) {
		if (!this.initialX || !this.initialY || !this.holdStart) {
			return;
		}
		super.onPointerMove(e);
		const multiPrefix = this.getMultiPrefix();

		if (
			this.renderTemplate(
				this.config[`${multiPrefix}drag_action`]?.action ?? 'none',
			) != 'none'
		) {
			// Drag actions
			const totalDeltaX = (this.currentX ?? 0) - this.initialX;
			const totalDeltaY = (this.currentY ?? 0) - this.initialY;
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
		} else if (e.isPrimary) {
			// Scroll-physics swipe actions
			const now = performance.now();
			const sensitivity = this.renderTemplate(
				this.config?.touch_threshold ?? SWIPE_THRESHOLD,
			) as number;

			if (e.pointerType === 'touch') {
				this.touchSamples.push({ x: e.clientX, y: e.clientY, t: now });
				while (
					this.touchSamples.length > 2 &&
					now - this.touchSamples[0].t > TOUCH_SAMPLE_WINDOW_MS
				) {
					this.touchSamples.shift();
				}
				const hadTrack = Boolean(this.touchScroll.track);
				await this.advanceScrollChannel(
					this.touchScroll,
					-(this.deltaX ?? 0),
					-(this.deltaY ?? 0),
					now,
					sensitivity,
					TOUCH_STEP_PX,
				);
				if (!hadTrack && this.touchScroll.track) {
					this.cancelHoldForDrag();
				}
			} else {
				const hadTrack = Boolean(this.pointerScroll.track);
				await this.advanceScrollChannel(
					this.pointerScroll,
					-(this.deltaX ?? 0),
					-(this.deltaY ?? 0),
					now,
					sensitivity,
					POINTER_STEP_PX,
				);
				if (!hadTrack && this.pointerScroll.track) {
					this.cancelHoldForDrag();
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
		this.touchSamples = [];
		this.resetScrollChannel(this.pointerScroll);
		this.resetScrollChannel(this.touchScroll);

		super.endAction();
	}

	cancelHoldForDrag() {
		this.holdMove = true;
		clearTimeout(this.holdTimer);
		clearInterval(this.holdInterval);
		this.holdTimer = undefined;
		this.holdInterval = undefined;
		this.hold = false;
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

	resetScrollChannel(channel: IScrollChannel) {
		channel.accX = 0;
		channel.accY = 0;
		channel.track = undefined;
	}

	async sendDirection(axis: 'x' | 'y', sign: number) {
		const direction: DirectionAction =
			axis === 'x' ? (sign > 0 ? 'right' : 'left') : sign > 0 ? 'down' : 'up';
		const actions = this.config[direction] as IActions | undefined;
		if (actions) {
			this.fireHapticEvent('light');
			await this.sendAction(`${this.getMultiPrefix()}tap_action`, actions);
		}
	}

	async fireScrollStep(
		channel: IScrollChannel,
		axis: 'x' | 'y',
		sign: number,
		now: number,
		inMomentum: boolean = false,
	) {
		channel.track = {
			axis,
			sign,
			firedAt: now,
			stepAcc: 0,
			revAcc: 0,
			crossAcc: 0,
			inMomentum,
		};
		channel.accX = 0;
		channel.accY = 0;

		await this.sendDirection(axis, sign);
	}

	async advanceScrollChannel(
		channel: IScrollChannel,
		dx: number,
		dy: number,
		now: number,
		threshold: number,
		stepPx: number,
	) {
		const track = channel.track;
		if (track) {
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

			if (now - track.firedAt < SCROLL_MIN_INTERVAL_MS) {
				return;
			}

			if (track.revAcc >= threshold) {
				await this.fireScrollStep(channel, track.axis, -track.sign, now);
			} else if (Math.abs(track.crossAcc) >= threshold) {
				await this.fireScrollStep(
					channel,
					track.axis === 'x' ? 'y' : 'x',
					Math.sign(track.crossAcc),
					now,
				);
			} else if (track.stepAcc >= stepPx) {
				await this.fireScrollStep(channel, track.axis, track.sign, now);
			}
			return;
		}

		channel.accX += dx;
		channel.accY += dy;

		const absX = Math.abs(channel.accX);
		const absY = Math.abs(channel.accY);
		if (Math.max(absX, absY) < threshold) {
			return;
		}

		const horizontal = absX > absY;
		await this.fireScrollStep(
			channel,
			horizontal ? 'x' : 'y',
			Math.sign(horizontal ? channel.accX : channel.accY),
			now,
		);
	}

	stopTouchMomentum(): boolean {
		if (this.touchMomentumFrame === undefined) {
			return false;
		}
		cancelAnimationFrame(this.touchMomentumFrame);
		this.touchMomentumFrame = undefined;
		return true;
	}

	startTouchMomentum(
		track: IScrollTrack,
		samples: { x: number; y: number; t: number }[],
	) {
		if (samples.length < 2) {
			return;
		}
		const now = performance.now();
		const last = samples[samples.length - 1];
		if (now - last.t > TOUCH_MAX_RELEASE_IDLE_MS) {
			return;
		}

		const first = samples[0];
		const dt = Math.max(last.t - first.t, 8);
		const delta = -(track.axis === 'x' ? last.x - first.x : last.y - first.y);
		const velocity = delta / dt;
		if (
			velocity * track.sign <= 0 ||
			Math.abs(velocity) < TOUCH_MOMENTUM_START_VELOCITY
		) {
			return;
		}

		const { axis, sign } = track;
		let speed = Math.abs(velocity);
		let prevNow = now;
		let acc = 0;
		let firedAt = track.firedAt;

		const step = (frameNow: number) => {
			const frameDt = Math.min(Math.max(frameNow - prevNow, 0), 50);
			prevNow = frameNow;

			acc += speed * frameDt;
			if (
				acc >= TOUCH_MOMENTUM_STEP_PX &&
				frameNow - firedAt >= TOUCH_MOMENTUM_INTERVAL_MS
			) {
				acc = 0;
				firedAt = frameNow;
				void this.sendDirection(axis, sign);
			}

			speed *= Math.pow(TOUCH_MOMENTUM_DECAY, frameDt);
			if (speed < TOUCH_MOMENTUM_STOP_VELOCITY) {
				this.stopTouchMomentum();
				return;
			}
			this.touchMomentumFrame = requestAnimationFrame(step);
		};

		this.touchMomentumFrame = requestAnimationFrame(step);
	}

	resetWheel() {
		clearTimeout(this.wheelIdleTimer);
		this.wheelIdleTimer = undefined;
		this.resetScrollChannel(this.wheelScroll);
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
			const track = this.wheelScroll.track;
			if (!track) {
				this.resetWheel();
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
				now - track.firedAt >= SCROLL_MIN_INTERVAL_MS
			) {
				await this.fireScrollStep(
					this.wheelScroll,
					track.axis,
					track.sign,
					now,
					true,
				);
			}
			return;
		}

		if (this.wheelScroll.track?.inMomentum) {
			this.resetWheel();
		}

		clearTimeout(this.wheelIdleTimer);
		this.wheelIdleTimer = setTimeout(() => this.resetWheel(), WHEEL_IDLE_MS);

		await this.advanceScrollChannel(
			this.wheelScroll,
			dx,
			dy,
			now,
			WHEEL_THRESHOLD,
			WHEEL_STEP_PX,
		);
	}

	disconnectedCallback() {
		this.resetWheel();
		this.stopTouchMomentum();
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
		if (DIRECTION_KEYS.includes(e.key)) {
			e.preventDefault();
			e.stopImmediatePropagation();
			if (!e.repeat) {
				if (e.type == 'keydown') {
					this.pointers = e.shiftKey ? 2 : 1;
					this.pressed = true;
					this.direction = e.key
						.replace('Arrow', '')
						.toLowerCase() as DirectionAction;
					this.setHoldTimer();
					this.fireHapticEvent('light');
					await this.sendAction(
						`${this.getMultiPrefix()}tap_action`,
						this.getDirectionActions(),
					);
				} else {
					this.endAction();
				}
			}
			return;
		}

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
