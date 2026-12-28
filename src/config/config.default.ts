export default {
    rootPath: "/app/",

    // this should match signature in graphql-router remote-data-source.js
    // and is meant for securing traffic, because image-splitter is also publicly accessible for direct file uploads
    routerSignature: "a239vmwoeifworg",

    // we use sentry for error tracking
    sentryDsn: "",

    // schema registry is used for graphql schema updates
    schema_registry_url: process.env.NATIVE ? 'http://localhost:6001/schema/push' :'http://gql-schema-registry:3000/schema/push',
    
    // schema-registry needs to know the url of current service for graphql-router to route traffic
    selfUrl: "image-splitter:8800",

    // url of the yolo_v5 model
    yolo_v5_url: "http://models-bee-detector:8700/", // models-bee-detector

    // url of the models-drone-bees service
    models_drone_bees_url: "http://models-drone-bees:8751/",

    // url of the models-queen-bee-detector service
    models_queen_bee_detector_url: process.env.QUEEN_BEE_DETECTOR_URL || "http://127.0.0.1:8710/detect",

    // url of the models-frame-resources service
    models_frame_resources_url: "http://models-frame-resources:8540/",

    // url of the telemetry-api service
    telemetry_api_url: "http://telemetry-api:4000/graphql",

    // DB connection details, used also for migrations
    postgres: {
        host: process.env.DB_HOST || (process.env.NATIVE ? 'localhost' : 'postgres'),
        port: process.env.DB_PORT || '5432',
        user: process.env.DB_USER || 'test',
        password: process.env.DB_PASSWORD || 'test',
        database: process.env.DB_NAME || 'image_splitter',
        // disable | prefer | require | no-verify
        ssl: process.env.DB_SSL || 'prefer',
        // optional pool limits, defaults live in src/models/storage.ts
        poolSize: process.env.DB_POOL_SIZE,
        idleTimeoutMilliseconds: process.env.DB_IDLE_TIMEOUT_MS,
    },

    // please set own AWS S3 bucket credentials
    aws: {
        "bucket": "gratheon-test",
        "key": "minio-admin",
        "secret": "minio-admin",

        // used in dev/test env only
        "target_upload_endpoint": "http://minio:19000/",

        "url": {
            "public": "http://localhost:19000/gratheon-test/"
            // "public": "https://gratheon-test.s3.eu-central-1.amazonaws.com/",
        },

    },

    jwt: {
        // this must match user-cycle JWT_KEY
        privateKey: "okzfERFAXXbRTQWkGFfjo3EcAXjRijnGnaAMEsTXnmdjAVDkQrfyLzscPwUiymbj",
    },

    models: {
        varroaBottomUrl: process.env.VARROA_BOTTOM_URL || 'http://models-varroa-bottom:8750',
        varroaOnBeeUrl: process.env.VARROA_ON_BEE_URL || 'http://models-varroa-on-bee:8752'
    },

    // TypeSafe System One ("jev") classifier, https://docs.typesafe.ai/images
    // Without an API key the frame photo check and queen cell classification are switched off.
    jev: {
        apiKey: process.env.TYPESAFE_API_KEY || "",
        url: process.env.JEV_URL || "https://api.typesafe.ai/v1/systemone",
        // pinned: probabilities shift between releases, so upgrade on purpose
        model: process.env.JEV_MODEL || "jev-1.16.0",
    },

    gemini: {
        apiKey: process.env.GEMINI_API_KEY || "",
        model: process.env.GEMINI_HIVE_MODEL || process.env.GEMINI_MODEL || "gemini-3.1-pro",
        // voice notes, the default lives in src/models/transcription.ts
        transcriptionModel: process.env.GEMINI_TRANSCRIPTION_MODEL || "",
    }
}
