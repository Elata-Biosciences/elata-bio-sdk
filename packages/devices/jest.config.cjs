module.exports = {
	transform: {
		"^.+\\.tsx?$": ["ts-jest", { diagnostics: false }],
	},
	testEnvironment: "node",
	// Tests run the sources of app-sdk and the shared port core, so they never
	// depend on a built dist.
	moduleNameMapper: {
		"^@elata-biosciences/app-sdk$": "<rootDir>/../app-sdk/src/index.ts",
		"^@elata-biosciences/app-sdk/(.*)$": "<rootDir>/../app-sdk/src/$1/index.ts",
		"^@elata-biosciences/contactlesskit/core$":
			"<rootDir>/../contactlesskit/src/core/index.ts",
	},
	testMatch: ["**/__tests__/**/*.test.ts"],
	moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json", "node"],
	collectCoverage: true,
	collectCoverageFrom: ["src/**/*.ts"],
	coverageDirectory: "coverage",
};
