export default {
    rootPath: process.env.ROOT_PATH || (process.env.NATIVE ? `${process.cwd()}/` : "/app/"),

    // this should match signature in graphql-router remote-data-source.js
    // and is meant for securing traffic, because image-splitter is also publicly accessible for direct file uploads
    routerSignature: "test-signature",

    // we use sentry for error tracking
    sentryDsn: "",

    // schema registry is used for graphql schema updates
    schema_registry_url: process.env.NATIVE ? 'http://localhost:6001/schema/push' :'http://gql-schema-registry:3000/schema/push',

    // schema-registry needs to know the url of current service for graphql-router to route traffic
    selfUrl: "image-splitter:8800",

    // url of the yolo_v5 model
    yolo_v5_url: "http://models-bee-detector:8700/",

    // url of the models-queen-bee-detector service
    models_queen_bee_detector_url: process.env.QUEEN_BEE_DETECTOR_URL || "http://127.0.0.1:8710/detect",

    // url of the models-frame-resources service
    models_frame_resources_url: "http://models-frame-resources:8540/",

    // DB connection details, used also for migrations
    postgres: {
        host: process.env.DB_HOST || (process.env.NATIVE ? 'localhost' : 'postgres-test'),
        port: process.env.DB_PORT || (process.env.NATIVE ? '5101' : '5432'),
        user: process.env.DB_USER || 'test',
        password: process.env.DB_PASSWORD || 'test',
        database: process.env.DB_NAME || 'image_splitter',
        // local test container runs without TLS
        ssl: process.env.DB_SSL || 'disable',
        // optional pool limits, defaults live in src/models/storage.ts
        poolSize: process.env.DB_POOL_SIZE,
        idleTimeoutMilliseconds: process.env.DB_IDLE_TIMEOUT_MS,
    },

    // please set own AWS S3 bucket credentials
    aws: {
        // minio
        "bucket": "gratheon-test",
        "key": "minio-admin",
        "secret": "minio-admin",

        "target_upload_endpoint": process.env.AWS_TARGET_UPLOAD_ENDPOINT || (process.env.NATIVE ? "http://localhost:19000/" : "http://minio:19000/"),

        "url": {
            "public": process.env.AWS_PUBLIC_URL || "http://localhost:19000/gratheon-test/"
            // "public": "https://gratheon-test.s3.eu-central-1.amazonaws.com/",
        },
    },

    jwt: {
        // this must match user-cycle JWT_KEY and config.default.ts for tests
        privateKey: "somerandomtoken",
    },

    models: {
        varroaBottomUrl: process.env.VARROA_BOTTOM_URL || "http://models-varroa-bottom:8750",
        varroaOnBeeUrl: process.env.VARROA_ON_BEE_URL || "http://models-varroa-on-bee:8752",
    },

    // never call the paid API from tests
    jev: {
        apiKey: "",
        url: "http://127.0.0.1:1/systemone",
        model: "jev-test",
    },

    gemini: {
        apiKey: process.env.GEMINI_API_KEY || "",
        model: process.env.GEMINI_HIVE_MODEL || process.env.GEMINI_MODEL || "gemini-3.1-pro",
        transcriptionModel: "gemini-test",
    }
}
