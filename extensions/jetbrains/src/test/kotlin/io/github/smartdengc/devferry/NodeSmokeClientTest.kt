package io.github.smartdengc.devferry
import org.junit.Assert.*
import org.junit.Test
import org.junit.Assume.assumeTrue
import java.nio.file.Path

class NodeSmokeClientTest {
    @Test fun recognizesOnlyExpectedVersionAndId() {
        assertTrue(NodeSmokeClient.isReady("""{"version":1,"id":"p0-node","type":"ready"}"""))
        assertFalse(NodeSmokeClient.isReady("""{"version":2,"id":"p0-node","type":"ready"}"""))
        assertFalse(NodeSmokeClient.isReady("""{"version":1,"id":"other","type":"ready"}"""))
    }
    @Test fun interactsWithActualNodeCoreAndClosesProcess() {
        val node = System.getProperty("devferry.smoke.node")
        val entry = System.getProperty("devferry.smoke.entry")
        assumeTrue("explicit P0 Node and Core paths required", node != null && entry != null)
        assertTrue(NodeSmokeClient.handshake(Path.of(node), Path.of(entry)))
    }
}
