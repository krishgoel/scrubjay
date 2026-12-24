function Icon({ children }: { children: React.ReactNode }) {
	return (
		<svg
			width={16}
			height={16}
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			{children}
		</svg>
	);
}

export const SettingsIcon = () => (
	<Icon>
		<path d="M2.25 5H8.5M12 5h1.75M2.25 11H4M7.5 11h6.25" />
		<circle cx="10.25" cy="5" r="1.75" />
		<circle cx="5.75" cy="11" r="1.75" />
	</Icon>
);

export const BackIcon = () => (
	<Icon>
		<path d="M10 3.5 5.5 8l4.5 4.5" />
	</Icon>
);
